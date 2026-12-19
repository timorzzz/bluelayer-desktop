//! A short-lived copy of live manual choices across one in-process core change.
//! Never expose it to the serializer, the log or a subsequent user.
use crate::{
    config::{Config, memory::Subscription},
    core::handle::Handle,
    utils::dirs,
};
use anyhow::{Result, ensure};
use bluelayer_core_snapshot::{CoreSnapshotKind, read_snapshot_at};
use clash_verge_logging::{Type, logging};
use serde_json::Value;
use std::time::Duration;
use tauri_plugin_mihomo::Mihomo;

#[derive(Default)]
pub(crate) struct Selectors(Vec<(String, String)>);

impl Selectors {
    pub(crate) fn read(routes: &Value) -> Self {
        let entries = routes["proxies"]
            .as_object()
            .into_iter()
            .flatten()
            .filter_map(|(name, group)| {
                if group["type"] != "Selector" {
                    return None;
                }
                let now = group["now"].as_str().filter(|s| !s.is_empty())?;
                Some((name.to_owned(), now.to_owned()))
            });
        Self(entries.collect())
    }

    fn pending<'a>(&'a self, routes: &'a Value) -> impl Iterator<Item = &'a (String, String)> {
        self.0.iter().filter(|(group, node)| {
            let entry = &routes["proxies"][group.as_str()];
            entry["type"] == "Selector"
                && entry["now"].as_str() != Some(node.as_str())
                && entry["all"]
                    .as_array()
                    .is_some_and(|members| members.iter().any(|member| member.as_str() == Some(node.as_str())))
        })
    }

    pub(crate) async fn replay(&self, client: &Mihomo, socket: &str, routes: &Value) -> Result<()> {
        let mut changed = false;
        for (group, node) in self.pending(routes) {
            changed = true;
            client.select_node_for_group(group, node).await?;
        }
        if changed {
            let live = read_snapshot_at(socket, CoreSnapshotKind::Proxies).await?;
            ensure!(self.pending(&live).next().is_none(), "Selector choice not confirmed");
        }
        Ok(())
    }
}

pub(super) struct SavedChoices {
    source: Subscription,
    socket: String,
    selectors: Selectors,
}

impl SavedChoices {
    pub(super) async fn capture() -> Option<Self> {
        // The committed subscription remains the same until the apply transaction finishes.
        let profiles = Config::profiles().await.data_arc();
        if !profiles.memory_active() {
            return None;
        }
        let source = profiles.memory.clone()?;
        let socket = dirs::ipc_path().ok()?.to_str()?.to_owned();
        let live = read_snapshot_at(&socket, CoreSnapshotKind::Proxies).await.ok()?;
        let selectors = Selectors::read(&live);
        Some(Self {
            source,
            socket,
            selectors,
        })
    }

    pub(super) async fn restore(saved: Option<Self>) {
        let Some(saved) = saved else { return };
        let task = async {
            // In service mode launcher acknowledgement can precede controller readiness.
            let live = loop {
                if Handle::global().is_exiting() {
                    return Ok(());
                }
                if let Ok(value) = read_snapshot_at(&saved.socket, CoreSnapshotKind::Proxies).await {
                    break value;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            };
            let profiles = Config::profiles().await;
            let current = profiles.data_arc();
            if !current.memory_active()
                || !profiles.latest_arc().memory_active()
                || !current
                    .memory
                    .as_ref()
                    .is_some_and(|s| std::ptr::eq(s.mapping(), saved.source.mapping()))
            {
                return Ok(());
            }
            let client = Handle::mihomo().await;
            saved.selectors.replay(&client, &saved.socket, &live).await
        };
        if !matches!(tokio::time::timeout(Duration::from_secs(5), task).await, Ok(Ok(()))) {
            logging!(warn, Type::Core, "Could not confirm manual selector restoration");
        }
    }
}

#[cfg(test)]
mod memory_tests {
    use super::Selectors;
    use serde_json::json;

    #[test]
    fn only_present_and_changed_manual_members_are_restored() {
        let before = json!({"proxies":{
            "GLOBAL":{"type":"Selector","now":"B"},
            "组":{"type":"Selector","now":"C"},
            "unchanged":{"type":"Selector","now":"B"},
            "removed":{"type":"Selector","now":"B"},
            "automatic":{"type":"URLTest","now":"B"},
            "changed":{"type":"Selector","now":"B"}
        }});
        let after = json!({"proxies":{
            "GLOBAL":{"type":"Selector","now":"DIRECT","all":["DIRECT","B"]},
            "组":{"type":"Selector","now":"A","all":["A","C"]},
            "unchanged":{"type":"Selector","now":"B","all":["A","B"]},
            "removed":{"type":"Selector","now":"A","all":["A"]},
            "automatic":{"type":"Selector","now":"A","all":["A","B"]},
            "changed":{"type":"URLTest","now":"A","all":["A","B"]}
        }});
        let saved = Selectors::read(&before);
        let mut pending: Vec<_> = saved.pending(&after).cloned().collect();
        pending.sort();
        assert_eq!(pending, vec![("GLOBAL".into(), "B".into()), ("组".into(), "C".into())]);
        assert!(saved.pending(&json!({"proxies":{}})).next().is_none());
    }
}
