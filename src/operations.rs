use crate::engine::Engine;
use crate::links::Endpoint;
use crate::model::{
    Capture, Diagnostic, Link, LinkEnd, Observation, Region, RegionSelector, Relation, Target,
};
use crate::sidecar;
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

pub fn at<T: serde::de::DeserializeOwned>(input: &Value, pointer: &str) -> Result<T> {
    let value = input
        .pointer(pointer)
        .with_context(|| format!("JSON Pointer {pointer:?} does not select a value"))?;
    serde_json::from_value(value.clone())
        .with_context(|| format!("invalid value at JSON Pointer {pointer:?}"))
}

pub async fn links(engine: &mut Engine<'_>) -> Result<Vec<Link>> {
    let links = engine.session.sidecar().await?.data.links.clone();
    let mut canonical = Vec::with_capacity(links.len());
    for link in links {
        canonical.push(sidecar::canonical_link(&engine.session.workspace, link).await?);
    }
    Ok(canonical)
}

/// Expand and normalize a Target, then resolve its RegionSelector to a Region.
async fn resolve_target(
    engine: &mut Engine<'_>,
    target: &Target,
) -> Result<(RegionSelector, Region)> {
    let selector = sidecar::canonical_selector(&engine.session.workspace, target).await?;
    let region = engine.resolve(&selector).await?;
    Ok((selector, region))
}

fn observations<'a>(
    engine: &Engine<'_>,
    regions: impl IntoIterator<Item = &'a Region>,
) -> BTreeMap<String, Observation> {
    let ids: BTreeSet<_> = regions
        .into_iter()
        .flat_map(|region| &region.observations)
        .collect();
    ids.into_iter()
        .map(|id| (id.clone(), engine.session.observation(id).clone()))
        .collect()
}

pub async fn read(engine: &mut Engine<'_>, input: Value, pointer: &str) -> Result<Value> {
    let endpoint: LinkEnd = at(&input, pointer)?;
    let (selector, region) = resolve_target(engine, &endpoint.target).await?;
    Ok(
        json!({"input":input, "selector":selector, "observations":observations(engine, [&region]), "region":region}),
    )
}

pub async fn compare(
    engine: &mut Engine<'_>,
    input: Value,
    left: &str,
    right: &str,
) -> Result<Value> {
    let left: LinkEnd = at(&input, left)?;
    let right: LinkEnd = at(&input, right)?;
    let (_, left) = resolve_target(engine, &left.target)
        .await
        .context("left Target")?;
    let (_, right) = resolve_target(engine, &right.target)
        .await
        .context("right Target")?;
    let relation = engine.compare(&left, &right).await?;
    Ok(
        json!({"input":input, "relation":relation, "observations":observations(engine, [&left, &right])}),
    )
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct CheckFinding {
    pub code: String,
    pub message: String,
    pub status: CheckStatus,
}

#[derive(Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum CheckStatus {
    Pass,
    Fail,
    NotApplicable,
}

#[derive(Debug, Serialize)]
pub struct Findings {
    pub extension: String,
    pub findings: Vec<CheckFinding>,
}

#[derive(Serialize)]
pub struct CaptureCheck {
    pub id: String,
    pub changed: bool,
}

/// One result per input Link. A Link-specific failure is recorded in `errors`
/// so that the remaining Links are still checked.
#[derive(Serialize)]
pub struct Checked {
    pub input: Value,
    pub valid: bool,
    /// `None` when the endpoint could not be resolved; `errors` says why.
    pub source: Option<Endpoint>,
    pub target: Option<Endpoint>,
    pub errors: Vec<Diagnostic>,
    /// Endpoints whose current Region selects nothing.
    pub empty: Vec<&'static str>,
    pub findings: Vec<Findings>,
    pub duplicates: Vec<String>,
    pub captures: BTreeMap<String, CaptureCheck>,
    pub observations: BTreeMap<String, Observation>,
    #[serde(skip)]
    pub link: Link,
}

impl Checked {
    fn fail(&mut self, stage: &str, subject: &str, error: &anyhow::Error) {
        self.errors.push(Diagnostic {
            stage: stage.into(),
            subject: subject.into(),
            message: format!("{error:#}"),
        });
        self.valid = false;
    }
}

struct Baseline {
    selector: RegionSelector,
    capture: Option<(String, Capture)>,
}

/// Expand the endpoint and load its Capture without starting an extension.
async fn baseline(
    engine: &Engine<'_>,
    end: &LinkEnd,
) -> std::result::Result<Baseline, (&'static str, anyhow::Error)> {
    let workspace = &engine.session.workspace;
    let selector = sidecar::canonical_selector(workspace, &end.target)
        .await
        .map_err(|error| ("selector", error))?;
    let Some(id) = &end.capture else {
        return Ok(Baseline {
            selector,
            capture: None,
        });
    };
    let capture = crate::storage::capture(workspace, id)
        .await
        .map_err(|error| ("capture", error))?;
    if capture.selector != selector {
        return Err((
            "capture",
            anyhow::anyhow!(
                "selector does not match Capture {id}; review and capture this endpoint again"
            ),
        ));
    }
    Ok(Baseline {
        selector,
        capture: Some((id.clone(), capture)),
    })
}

/// Fails only when the input is not a Link. Everything specific to the Link is
/// reported in the result.
pub async fn check(engine: &mut Engine<'_>, input: Value, pointer: &str) -> Result<Checked> {
    let link: Link = at(&input, pointer)?;
    link.validate()?;
    let mut checked = Checked {
        input,
        valid: true,
        source: None,
        target: None,
        errors: Vec::new(),
        empty: Vec::new(),
        findings: Vec::new(),
        duplicates: Vec::new(),
        captures: BTreeMap::new(),
        observations: BTreeMap::new(),
        link: link.clone(),
    };
    // Validate every baseline before interpreting either endpoint.
    let mut baselines = Vec::new();
    for (name, end) in [("source", &link.source), ("target", &link.target)] {
        match baseline(engine, end).await {
            Ok(baseline) => baselines.push((name, baseline)),
            Err((stage, error)) => checked.fail(stage, name, &error),
        }
    }
    let mut canonical = link;
    for (name, Baseline { selector, capture }) in baselines {
        let region = match engine.resolve(&selector).await {
            Ok(region) => region,
            Err(error) => {
                checked.fail("resolve", name, &error);
                continue;
            }
        };
        let confirmed = match capture {
            Some((id, capture)) => {
                let changed = capture.region.content != region.content;
                checked
                    .captures
                    .insert(name.to_owned(), CaptureCheck { id, changed });
                !changed
            }
            None => !region.empty,
        };
        checked.valid &= confirmed;
        if region.empty {
            checked.empty.push(name);
        }
        let endpoint = Endpoint {
            selector: selector.clone(),
            region,
        };
        if name == "source" {
            canonical.source.target = Target::RegionSelector(selector);
            checked.source = Some(endpoint);
        } else {
            canonical.target.target = Target::RegionSelector(selector);
            checked.target = Some(endpoint);
        }
    }
    let (Some(source), Some(target)) = (&checked.source, &checked.target) else {
        checked.observations = observations(
            engine,
            checked
                .source
                .iter()
                .chain(&checked.target)
                .map(|endpoint| &endpoint.region),
        );
        return Ok(checked);
    };
    checked.observations = observations(engine, [&source.region, &target.region]);
    let request = json!({"link":canonical,"source":source,"target":target});
    for checker in engine.session.workspace.config.checks.clone() {
        let mut request = request.clone();
        request["options"] = checker.options;
        let result = match engine.call(&checker.extension, "check", request).await {
            Ok(value) => {
                serde_json::from_value::<Vec<CheckFinding>>(value).context("invalid check response")
            }
            Err(error) => Err(error),
        };
        match result {
            Ok(findings) => {
                checked.valid &= findings
                    .iter()
                    .all(|finding| finding.status != CheckStatus::Fail);
                checked.findings.push(Findings {
                    extension: checker.extension,
                    findings,
                });
            }
            Err(error) => checked.fail("check", &checker.extension, &error),
        }
    }
    Ok(checked)
}

/// Only compare supplied Links whose endpoints both resolved. Each endpoint has
/// already been interpreted once.
/// O(n²) comparator calls in the worst case; annotation groups skip irrelevant pairs.
pub async fn duplicates(engine: &mut Engine<'_>, checked: &mut [Checked]) -> Result<()> {
    let mut ids = BTreeSet::new();
    let mut groups: BTreeMap<String, Vec<usize>> = BTreeMap::new();
    for (i, item) in checked.iter().enumerate() {
        ensure!(
            ids.insert(&item.link.id),
            "duplicate input Link ID: {}",
            item.link.id
        );
        if item.source.is_some() && item.target.is_some() {
            groups
                .entry(serde_json::to_string(&item.link.annotation)?)
                .or_default()
                .push(i);
        }
    }
    drop(ids);
    for group in groups.values() {
        for (position, &i) in group.iter().enumerate() {
            for &j in &group[position + 1..] {
                let same: Result<bool> = async {
                    let (first, second) = (&checked[i], &checked[j]);
                    for (left, right) in [
                        (&first.source, &second.source),
                        (&first.target, &second.target),
                    ] {
                        let (Some(left), Some(right)) = (left, right) else {
                            unreachable!("grouped Links have both endpoints")
                        };
                        // Regions of different domains are never the same Region.
                        if left.region.domain != right.region.domain
                            || engine.compare(&left.region, &right.region).await? != Relation::Equal
                        {
                            return Ok(false);
                        }
                    }
                    Ok(true)
                }
                .await;
                let (first, second) = (checked[i].link.id.clone(), checked[j].link.id.clone());
                match same {
                    Ok(true) => {
                        checked[i].duplicates.push(second);
                        checked[j].duplicates.push(first);
                        checked[i].valid = false;
                        checked[j].valid = false;
                    }
                    Ok(false) => {}
                    Err(error) => {
                        checked[i].fail("duplicates", &second, &error);
                        checked[j].fail("duplicates", &first, &error);
                    }
                }
            }
        }
    }
    Ok(())
}

/// Read a stored result without expansion, observation, or extension processes.
pub async fn read_captured(engine: &Engine<'_>, input: Value, pointer: &str) -> Result<Value> {
    let value: Value = at(&input, pointer)?;
    let id = match &value {
        Value::String(id) => id.clone(),
        Value::Object(object) if object.len() == 1 && object.contains_key("capture") => {
            object["capture"]
                .as_str()
                .context("Capture ID must be a string")?
                .to_owned()
        }
        Value::Object(_) => {
            let endpoint: LinkEnd =
                serde_json::from_value(value).context("invalid captured endpoint")?;
            endpoint
                .capture
                .context("endpoint has no Capture; capture it first")?
        }
        _ => anyhow::bail!("captured read requires a Capture ID or endpoint"),
    };
    let capture = crate::storage::capture(&engine.session.workspace, &id).await?;
    Ok(
        json!({"input":input, "capture":id, "selector":capture.selector, "region":capture.region,
        "observations":capture.observations, "captured_at":capture.captured_at}),
    )
}

async fn capture_target(engine: &mut Engine<'_>, target: &Target) -> Result<(String, Capture)> {
    let (selector, region) = resolve_target(engine, target).await?;
    let capture = Capture {
        selector,
        observations: observations(engine, [&region]),
        region,
        captured_at: crate::workspace::timestamp(),
    };
    let id = crate::storage::save_capture(&engine.session.workspace, &capture).await?;
    Ok((id, capture))
}

pub async fn capture(engine: &mut Engine<'_>, input: Value, pointer: &str) -> Result<Value> {
    let endpoint: LinkEnd = at(&input, pointer)?;
    let (id, capture) = capture_target(engine, &endpoint.target).await?;
    Ok(
        json!({"input":input, "capture":id, "selector":capture.selector, "region":capture.region,
        "observations":capture.observations, "captured_at":capture.captured_at}),
    )
}

pub async fn capture_link(engine: &mut Engine<'_>, id: &str, endpoints: &[&str]) -> Result<Value> {
    let before = engine.session.sidecar().await?.clone();
    let index = before
        .data
        .links
        .iter()
        .position(|link| link.id == id)
        .with_context(|| format!("unknown Link ID: {id}"))?;
    let link = &before.data.links[index];
    let mut captures = Vec::new();
    for endpoint in endpoints {
        let end = match *endpoint {
            "source" => &link.source,
            "target" => &link.target,
            _ => anyhow::bail!("invalid endpoint: {endpoint}"),
        };
        let (capture, _) = capture_target(engine, &end.target).await?;
        captures.push(((*endpoint).to_owned(), capture));
    }
    sidecar::record_captures(&engine.session.workspace, &before, index, &captures).await?;
    engine.session.sidecar = None;
    Ok(json!({"link":id, "captures":captures.into_iter().collect::<BTreeMap<_,_>>()}))
}

pub async fn refresh(
    engine: &mut Engine<'_>,
    resources: &[String],
    all: bool,
) -> Result<Vec<Observation>> {
    use crate::workspace::ObservationPolicy;
    let mut selected = BTreeSet::new();
    if all {
        for link in links(engine).await? {
            for endpoint in [link.source, link.target] {
                let selector =
                    sidecar::canonical_selector(&engine.session.workspace, &endpoint.target)
                        .await?;
                if let Some(resource) = selector.resource
                    && engine.session.workspace.observation_policy(&resource)
                        == ObservationPolicy::Refreshed
                {
                    selected.insert(resource);
                }
            }
        }
    } else {
        for resource in resources {
            let resource = engine
                .session
                .workspace
                .normalize_resource(resource)
                .await?;
            ensure!(
                engine.session.workspace.observation_policy(&resource)
                    == ObservationPolicy::Refreshed,
                "Resource is not configured as refreshed: {resource}"
            );
            selected.insert(resource);
        }
    }
    let mut observations = Vec::new();
    for resource in selected {
        let observation = engine.observe(&resource).await?;
        crate::storage::save_observation(
            &engine.session.workspace,
            &observation,
            engine.session.bytes(&observation)?,
        )
        .await?;
        observations.push(observation);
    }
    // Adopt the batch only after every observation has succeeded.
    if !observations.is_empty() {
        crate::storage::adopt(&engine.session.workspace, &observations).await?;
    }
    Ok(observations)
}
