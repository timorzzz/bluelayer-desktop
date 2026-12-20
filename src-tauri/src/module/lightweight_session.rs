//! One handoff per destroyed main window. The binding is an opaque digest of
//! the login and subscription. No credentials, profile body or files here.
use std::sync::Mutex;

#[derive(Default)]
pub(crate) struct LightweightSession {
    active: Option<String>,
    pending: bool,
}

impl LightweightSession {
    pub(crate) fn bind(&mut self, key: Option<String>) {
        let valid = key.filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()));
        // A refresh can finish after window destruction. Only the same login
        // and subscription may inherit that pending wake.
        self.pending &= valid.is_some() && self.active == valid;
        self.active = valid;
    }

    pub(crate) const fn arm(&mut self) {
        self.pending = self.active.is_some();
    }

    pub(crate) const fn pending(&self) -> bool {
        self.pending
    }

    pub(crate) fn take(&mut self) -> Option<String> {
        if !std::mem::take(&mut self.pending) {
            return None;
        }
        self.active.clone()
    }
}

static SESSION: Mutex<LightweightSession> = Mutex::new(LightweightSession {
    active: None,
    pending: false,
});

pub(crate) fn session() -> std::sync::MutexGuard<'static, LightweightSession> {
    SESSION.lock().unwrap_or_else(|err| err.into_inner())
}

#[cfg(test)]
mod tests {
    use super::LightweightSession;

    #[test]
    fn only_one_resume_per_window_in_the_same_process() {
        let mut state = LightweightSession::default();
        state.arm();
        assert_eq!(state.take(), None);
        state.bind(Some("a".repeat(64)));
        assert_eq!(state.take(), None);
        for _ in 0..10 {
            state.arm();
            assert_eq!(state.take(), Some("a".repeat(64)));
            assert_eq!(state.take(), None);
        }
        assert_eq!(LightweightSession::default().take(), None);
    }

    #[test]
    fn same_session_refresh_during_sleep_keeps_the_handoff() {
        let mut state = LightweightSession::default();
        state.bind(Some("a".repeat(64)));
        state.arm();
        state.bind(Some("a".repeat(64)));
        assert!(state.pending());
        assert_eq!(state.take(), Some("a".repeat(64)));
        assert!(!state.pending());
    }

    #[test]
    fn logout_or_replacement_invalidates_a_pending_wake() {
        let mut state = LightweightSession::default();
        for replacement in [None, Some("b".repeat(64)), Some("invalid".into())] {
            state.bind(Some("a".repeat(64)));
            state.arm();
            state.bind(replacement.clone());
            assert_eq!(state.take(), None);
            state.arm();
            assert_eq!(state.take(), replacement.filter(|s| s.len() == 64));
        }
    }
}
