//! **What may go out on the link to a hub now** (#197's re-check): one decision for the
//! firmware's main loop and the lab's simulator (which checks its copy against
//! `lifeline-vectors.json`), so the two cannot drift. The lab once sent its trust answers on the
//! lifeline while the board held them until a `welcome` that never comes there; that gap now
//! fails the gate.
//!
//! The update messages travel on the encrypted link to the pinned hub only (ADR 0015):
//! welcomed ([`LinkState::Live`]) or kept on the lifeline ([`LinkState::Lifeline`], section 5),
//! where they are all the link is for.

/// Where the link to the hub stands, as the device knows it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LinkState {
    /// No link.
    Down,
    /// Opening: the socket, the challenge or the handshake.
    Opening,
    /// `hello` sent; neither `welcome` nor `lifeline` yet.
    Hello,
    /// The hub keeps this shrimp on the lifeline (a `lifeline` message): updates only.
    Lifeline,
    /// Welcomed.
    Live,
}

/// Which link it is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Peer {
    /// Version 3's encrypted link.
    pub encrypted: bool,
    /// To the hub this device paired with (`NK` to the pinned hub; not a pairing link, not a
    /// local one).
    pub pinned: bool,
}

/// A message about updates the device wants to send.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outgoing {
    /// `firmware-trust`: an answer to the hub's firmware key ([`super::trust`]).
    TrustAnswer,
    /// `update-request`: the owner's Yes to "Go back to the hub's firmware?"
    /// ([`super::lifeline::request_json`]).
    UpdateRequest,
    /// `update-state` about an offer under way: its answer, a pull, a failure.
    UpdateState,
    /// `update-state` `proven` or `rolled-back`: the report the hub is owed after a restart.
    UpdateReport,
}

/// What to do with it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Gate {
    Send,
    /// Keep it for a link where it may go (the next one to the pinned hub).
    Hold,
    /// Never: it belongs to a link or a screen that is gone.
    Drop,
}

impl LinkState {
    pub const ALL: [LinkState; 5] = [
        LinkState::Down,
        LinkState::Opening,
        LinkState::Hello,
        LinkState::Lifeline,
        LinkState::Live,
    ];

    /// Its name in `lifeline-vectors.json`.
    pub fn name(self) -> &'static str {
        match self {
            LinkState::Down => "down",
            LinkState::Opening => "opening",
            LinkState::Hello => "hello",
            LinkState::Lifeline => "lifeline",
            LinkState::Live => "live",
        }
    }
}

impl Outgoing {
    pub const ALL: [Outgoing; 4] = [
        Outgoing::TrustAnswer,
        Outgoing::UpdateRequest,
        Outgoing::UpdateState,
        Outgoing::UpdateReport,
    ];

    /// Its name in `lifeline-vectors.json`.
    pub fn name(self) -> &'static str {
        match self {
            Outgoing::TrustAnswer => "trust-answer",
            Outgoing::UpdateRequest => "update-request",
            Outgoing::UpdateState => "update-state",
            Outgoing::UpdateReport => "update-report",
        }
    }
}

impl Gate {
    /// Its name in `lifeline-vectors.json`.
    pub fn name(self) -> &'static str {
        match self {
            Gate::Send => "send",
            Gate::Hold => "hold",
            Gate::Drop => "drop",
        }
    }
}

/// Whether `m` may go out now on a link to `peer` that stands at `link`.
///
/// - Only the encrypted link to the pinned hub carries them. Elsewhere the trust answers and the
///   report wait for it; an offer's answers and a request belong to the link that heard the
///   offer or showed the question, and are dropped.
/// - On it, a trust answer and the report wait until the hub has answered `hello`. After that
///   they go out, welcomed or on the lifeline alike.
/// - An offer's answers go out welcomed or on the lifeline (an offer comes only then).
/// - `update-request` goes out only on the lifeline: the screen it answers exists only there,
///   and the hub refuses it from a shrimp it serves fully.
pub fn gate(link: LinkState, peer: Peer, m: Outgoing) -> Gate {
    let to_pin = peer.encrypted && peer.pinned;
    let answered = matches!(link, LinkState::Lifeline | LinkState::Live);
    match m {
        Outgoing::TrustAnswer | Outgoing::UpdateReport if to_pin && answered => Gate::Send,
        Outgoing::TrustAnswer | Outgoing::UpdateReport => Gate::Hold,
        Outgoing::UpdateState if to_pin && answered => Gate::Send,
        Outgoing::UpdateRequest if to_pin && link == LinkState::Lifeline => Gate::Send,
        Outgoing::UpdateState | Outgoing::UpdateRequest => Gate::Drop,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PIN: Peer = Peer {
        encrypted: true,
        pinned: true,
    };

    #[test]
    fn on_the_lifeline_every_update_message_goes_out() {
        // The board once held its trust answers there until a `welcome` that never comes.
        for m in Outgoing::ALL {
            assert_eq!(gate(LinkState::Lifeline, PIN, m), Gate::Send, "{m:?}");
        }
    }

    #[test]
    fn welcomed_all_but_the_request_go_out() {
        assert_eq!(
            gate(LinkState::Live, PIN, Outgoing::TrustAnswer),
            Gate::Send
        );
        assert_eq!(
            gate(LinkState::Live, PIN, Outgoing::UpdateState),
            Gate::Send
        );
        assert_eq!(
            gate(LinkState::Live, PIN, Outgoing::UpdateReport),
            Gate::Send
        );
        assert_eq!(
            gate(LinkState::Live, PIN, Outgoing::UpdateRequest),
            Gate::Drop
        );
    }

    #[test]
    fn before_the_hubs_answer_and_off_the_pinned_link_nothing_goes_out() {
        for link in [LinkState::Down, LinkState::Opening, LinkState::Hello] {
            assert_eq!(gate(link, PIN, Outgoing::TrustAnswer), Gate::Hold);
            assert_eq!(gate(link, PIN, Outgoing::UpdateReport), Gate::Hold);
            assert_eq!(gate(link, PIN, Outgoing::UpdateState), Gate::Drop);
            assert_eq!(gate(link, PIN, Outgoing::UpdateRequest), Gate::Drop);
        }
        for peer in [
            Peer {
                encrypted: false,
                pinned: true,
            },
            Peer {
                encrypted: true,
                pinned: false,
            },
        ] {
            for link in LinkState::ALL {
                assert_eq!(gate(link, peer, Outgoing::TrustAnswer), Gate::Hold);
                assert_eq!(gate(link, peer, Outgoing::UpdateReport), Gate::Hold);
                assert_eq!(gate(link, peer, Outgoing::UpdateState), Gate::Drop);
                assert_eq!(gate(link, peer, Outgoing::UpdateRequest), Gate::Drop);
            }
        }
    }
}
