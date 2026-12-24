//! Networks set from the owner's phone (ADR 0019): the hub's `networks` request over the pinned,
//! encrypted link and the device's `networks-result`.
//!
//! - **Saving stages.** A network goes into the saved list ([`super::LIST_KEY`]) without being
//!   tried, so it may be out of range. The network in use is never changed or forgotten from
//!   here (`active`): that could cut the link the answer travels on. USB setup does that.
//! - **One write.** Both edits write the list's one key, so NVS holds the old list or the new
//!   one. What the device uses changes only once the write succeeded.
//! - **No secret leaves.** Errors are short codes, a reply names networks only, and `Debug`
//!   shows neither names nor passwords.

use alloc::string::{String, ToString};
use alloc::vec::Vec;
use core::net::SocketAddrV4;

use serde::de::IgnoredAny;
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;

use super::{check_pass, check_ssid, encode_list, Setup, Wifi, LIST_KEY, NETS_MAX, PASS_MAX};
use crate::link::store::Store;

/// A request's id: this many lowercase hex digits.
pub const ID_LEN: usize = 16;

/// What the owner asks for.
#[derive(Clone, PartialEq, Eq)]
pub enum NetworkAction {
    List,
    /// Keep a network for later. An empty password: an open network.
    Save {
        ssid: String,
        password: String,
    },
    Forget {
        ssid: String,
    },
    /// Reach the hub over the tailnet too, at this address (the hub's own, `100.x.y.z:port`).
    Enable {
        endpoint: String,
    },
    Disable,
    /// Disable, and remove the tailnet identity from the device.
    Logout,
}

impl NetworkAction {
    /// Its name for the log.
    pub fn name(&self) -> &'static str {
        match self {
            NetworkAction::List => "list",
            NetworkAction::Save { .. } => "save",
            NetworkAction::Forget { .. } => "forget",
            NetworkAction::Enable { .. } => "enable",
            NetworkAction::Disable => "disable",
            NetworkAction::Logout => "logout",
        }
    }
}

/// The action's name alone: never a password, a network's name or an address.
impl core::fmt::Debug for NetworkAction {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str(self.name())
    }
}

/// The tailnet as the device knows it. `state`: `off`, `waiting`, `login`, `connecting`,
/// `connected` or `error`; `route`: `lan` or `tailnet`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct TailnetState {
    pub supported: bool,
    pub enabled: bool,
    pub state: &'static str,
    pub route: &'static str,
}

impl TailnetState {
    /// A board without it, or a boot without the network.
    pub const UNSUPPORTED: TailnetState = TailnetState {
        supported: false,
        enabled: false,
        state: "off",
        route: "lan",
    };
}

/// A `networks` message. An action that does not read keeps its id, so it is answered.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NetworkRequest {
    pub id: String,
    pub action: Result<NetworkAction, &'static str>,
}

/// Enough to answer.
#[derive(Deserialize)]
struct Head {
    id: String,
}

/// The whole message, and nothing else in it.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Whole<'a> {
    #[serde(rename = "t")]
    _t: IgnoredAny,
    #[serde(rename = "id")]
    _id: IgnoredAny,
    #[serde(borrow)]
    action: &'a RawValue,
}

#[derive(Deserialize)]
struct Kind {
    kind: String,
}

/// The fields of every action; [`action`] takes exactly those of its kind.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Fields {
    #[serde(rename = "kind")]
    _kind: IgnoredAny,
    ssid: Option<String>,
    password: Option<String>,
    endpoint: Option<String>,
}

impl NetworkRequest {
    /// None: no id to answer to (nothing is said).
    pub(crate) fn parse(json: &str) -> Option<NetworkRequest> {
        let Head { id } = serde_json::from_str(json).ok()?;
        let hex = |b: u8| matches!(b, b'0'..=b'9' | b'a'..=b'f');
        (id.len() == ID_LEN && id.bytes().all(hex)).then(|| NetworkRequest {
            id,
            action: read::<Whole>(json).and_then(|w| action(w.action.get())),
        })
    }
}

/// serde's own words can quote a value: only the code leaves here.
fn read<'a, T: Deserialize<'a>>(json: &'a str) -> Result<T, &'static str> {
    serde_json::from_str(json).map_err(|_| "invalid")
}

fn action(json: &str) -> Result<NetworkAction, &'static str> {
    let Kind { kind } = read(json)?;
    let kinds = ["list", "save", "forget", "enable", "disable", "logout"];
    if !kinds.contains(&kind.as_str()) {
        return Err("unsupported"); // a newer hub's
    }
    let f: Fields = read(json)?;
    Ok(match (kind.as_str(), f.ssid, f.password, f.endpoint) {
        ("list", None, None, None) => NetworkAction::List,
        ("save", Some(ssid), Some(password), None) => {
            check(&ssid, &password)?;
            NetworkAction::Save { ssid, password }
        }
        ("forget", Some(ssid), None, None) => {
            check_ssid(&ssid).map_err(|_| "invalid")?;
            NetworkAction::Forget { ssid }
        }
        ("enable", None, None, Some(endpoint)) => {
            tailnet_endpoint(&endpoint).ok_or("invalid")?;
            NetworkAction::Enable { endpoint }
        }
        ("disable", None, None, None) => NetworkAction::Disable,
        ("logout", None, None, None) => NetworkAction::Logout,
        _ => return Err("invalid"),
    })
}

/// As over USB, without the raw 64-digit key: a phrase of 8 to 63 characters or none.
fn check(ssid: &str, pass: &str) -> Result<(), &'static str> {
    if pass.len() >= PASS_MAX || check_ssid(ssid).is_err() || check_pass(pass).is_err() {
        return Err("invalid");
    }
    Ok(())
}

/// The hub's address on a tailnet, as `TailnetEndpoint` in `packages/protocol` has it: an IPv4
/// address in 100.64.0.0/10 outside the ranges Tailscale keeps for itself, and a port.
pub fn tailnet_endpoint(s: &str) -> Option<SocketAddrV4> {
    let a: SocketAddrV4 = s.parse().ok()?;
    let kept = matches!(
        a.ip().octets(),
        [100, 100, 0 | 100, _] | [100, 115, 92 | 93, _]
    );
    let inside = matches!(a.ip().octets(), [100, 64..=127, ..]);
    // Written the one way (`07979` reads as a port too).
    (inside && !kept && a.port() != 0 && a.to_string() == s).then_some(a)
}

/// The console's `tailnet` lines: `tailnet` (how it stands), `tailnet <address>:<port>`,
/// `tailnet disable`, `tailnet logout`. None: another command.
pub fn tailnet_command(line: &str) -> Option<Result<NetworkAction, &'static str>> {
    let mut words = line.split_ascii_whitespace();
    if words.next() != Some("tailnet") {
        return None;
    }
    Some(match (words.next(), words.next()) {
        (None, _) => Ok(NetworkAction::List),
        (Some("disable"), None) => Ok(NetworkAction::Disable),
        (Some("logout"), None) => Ok(NetworkAction::Logout),
        (Some(a), None) if tailnet_endpoint(a).is_some() => {
            Ok(NetworkAction::Enable { endpoint: a.into() })
        }
        _ => Err("invalid"),
    })
}

/// Writes the saved networks alone (one key: atomic). The record stays as it is.
pub fn save_list<S: Store>(s: &mut S, list: &[Wifi]) -> Result<(), S::Error> {
    s.set(LIST_KEY, &encode_list(list))
}

#[derive(Serialize)]
struct Network<'a> {
    ssid: &'a str,
    current: bool,
    secured: bool,
}

#[derive(Serialize)]
struct NetworkState<'a> {
    wifi: Vec<Network<'a>>,
    tailnet: TailnetState,
}

#[derive(Serialize)]
struct Reply<'a> {
    t: &'static str,
    id: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    state: Option<NetworkState<'a>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<&'static str>,
}

impl Setup {
    /// The network joined last or the one in turn: neither changes from the phone.
    fn in_use(&self, ssid: &str) -> bool {
        self.net.as_ref().is_some_and(|n| n.ssid == ssid)
            || self.saved.get(self.at).is_some_and(|w| w.ssid == ssid)
    }

    /// Whether a saved network that is not in use may change now.
    fn editable(&self, ssid: &str) -> Result<(), &'static str> {
        if self.trial.is_some() {
            Err("busy")
        } else if self.locked || self.net.is_none() {
            // The list is not ours to write, or there is no record it would go with.
            Err("storage")
        } else if self.in_use(ssid) {
            Err("active")
        } else {
            Ok(())
        }
    }

    /// Saves a network without trying it, or gives a saved one its new password. `write` stores
    /// the list ([`save_list`]) and says whether it did: only then is the network saved here too.
    pub fn stage(
        &mut self,
        ssid: &str,
        pass: &str,
        write: impl FnOnce(&[Wifi]) -> bool,
    ) -> Result<(), &'static str> {
        check(ssid, pass)?;
        self.editable(ssid)?;
        let mut saved = self.saved.clone();
        match saved.iter().position(|w| w.ssid == ssid) {
            Some(i) => saved[i].pass = pass.into(),
            None if saved.len() >= NETS_MAX => return Err("full"),
            None => saved.push(Wifi {
                ssid: ssid.into(),
                pass: pass.into(),
            }),
        }
        if !write(&saved) {
            return Err("storage");
        }
        self.saved = saved;
        Ok(())
    }

    /// Forgets a saved network that is not in use (`write` as for [`Setup::stage`]).
    pub fn unstage(
        &mut self,
        ssid: &str,
        write: impl FnOnce(&[Wifi]) -> bool,
    ) -> Result<(), &'static str> {
        self.editable(ssid)?;
        let i = self.saved.iter().position(|w| w.ssid == ssid);
        let i = i.ok_or("missing")?;
        let mut saved = self.saved.clone();
        saved.remove(i);
        if !write(&saved) {
            return Err("storage");
        }
        self.saved = saved;
        // The one in use stays the one in use.
        if self.at > i {
            self.at -= 1;
        }
        Ok(())
    }

    /// The networks a reply names: at most [`NETS_MAX`], as the protocol takes. After a rollback
    /// the list can be longer; then the one joined last is always among them, and the others
    /// come up as saved ones are forgotten.
    fn named(&self) -> Vec<&Wifi> {
        let mut named: Vec<&Wifi> = self.saved.iter().collect();
        while named.len() > NETS_MAX {
            let current = |w: &Wifi| self.net.as_ref().is_some_and(|n| n.ssid == w.ssid);
            let last = named.len() - 1;
            named.remove(last - usize::from(current(named[last])));
        }
        named
    }

    /// The `networks-result` for request `id`: the state now, or why it was refused.
    pub fn networks_reply(
        &self,
        id: &str,
        result: Result<(), &'static str>,
        tailnet: TailnetState,
    ) -> String {
        let state = result.is_ok().then(|| NetworkState {
            wifi: self
                .named()
                .into_iter()
                .map(|w| Network {
                    ssid: &w.ssid,
                    current: self.net.as_ref().is_some_and(|n| n.ssid == w.ssid),
                    secured: !w.pass.is_empty(),
                })
                .collect(),
            tailnet,
        });
        let reply = Reply {
            t: "networks-result",
            id,
            state,
            error: result.err(),
        };
        serde_json::to_string(&reply).unwrap_or_default()
    }
}
