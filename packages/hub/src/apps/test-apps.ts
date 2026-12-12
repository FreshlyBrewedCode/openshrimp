/**
 * Apps for the tests. `remindersApp` is close to the built-in Reminders app (#40): one app, many
 * items; `add` stores an item and schedules `fire`; `fire` shows a needs-you card; the answer
 * runs `answer`, which snoozes ("Later": again in 30 minutes) or marks it done and shows a
 * check for ten minutes.
 */

const due = {
  schemaVersion: 2,
  root: "widget",
  elements: {
    widget: {
      type: "Widget",
      props: { status: "needs-you", kind: "reminder" },
      children: ["text", "choice", "label"],
    },
    text: { type: "Headline", props: { text: { $state: "/text" } } },
    choice: {
      type: "Choice",
      props: {
        options: [
          { label: "Later", value: "later" },
          { label: "Done", value: "done" },
        ],
      },
    },
    label: { type: "Label", props: { text: "Reminder" } },
  },
};

const done = {
  schemaVersion: 2,
  root: "widget",
  elements: {
    widget: {
      type: "Widget",
      props: { status: "notice", kind: "reminder", mark: "check" },
      children: ["value", "label"],
    },
    value: { type: "Headline", props: { text: { $state: "/text" } } },
    label: { type: "Label", props: { text: "Reminder" } },
  },
};

export function remindersApp() {
  return {
    manifestVersion: 1,
    id: "reminders",
    title: "Reminders",
    description: "Reminds you at a time you choose; answer Later or Done on the device.",
    state: { items: [], next: 1 },
    widgets: { due, done },
    actions: {
      add: {
        description:
          'Add a reminder: what, and when ("19:00", "+30m" or ISO 8601); repeat daily or on weekdays.',
        params: {
          text: { type: "string", maxLength: 40, description: "What to remind of." },
          at: { type: "string", description: '"19:00", "+30m" or an ISO 8601 time.' },
          repeat: { type: "string", enum: ["daily", "weekdays"], optional: true },
        },
        sample: { text: "Take out the trash", at: "19:00" },
        code: [
          `const n = await tools.store.get("/next");`,
          `const id = "r" + n;`,
          `await tools.store.set("/next", n + 1);`,
          `await tools.store.set("/items/-", { id, text: params.text, at: params.at, repeat: params.repeat ?? null, done: 0 });`,
          `await tools.schedule.at(params.at, "fire", { id }, { id, repeat: params.repeat });`,
          `return { id };`,
        ].join("\n"),
      },
      remove: {
        description: "Remove a reminder by its id.",
        params: { id: { type: "string" } },
        sample: { id: "r1" },
        code: [
          `const items = await tools.store.get("/items");`,
          `await tools.store.set("/items", items.filter((i) => i.id !== params.id));`,
          `await tools.schedule.cancel(params.id);`,
          `await tools.screen.dismiss(params.id);`,
          `return { removed: items.length - (await tools.store.get("/items")).length };`,
        ].join("\n"),
      },
      list: {
        description: "Every reminder.",
        code: `return await tools.store.get("/items");`,
      },
    },
    functions: {
      fire: {
        description: "A reminder is due: show it.",
        code: [
          `const item = (await tools.store.get("/items")).find((i) => i.id === params.id);`,
          `if (!item) return "gone";`,
          `await tools.screen.show("due", { key: item.id, state: { text: item.text } });`,
          `return "shown";`,
        ].join("\n"),
      },
      answer: {
        description: "The answer on the device: later snoozes 30 minutes, done shows a check.",
        code: [
          `const items = await tools.store.get("/items");`,
          `const i = items.findIndex((x) => x.id === params.key);`,
          `if (i < 0) return "gone";`,
          `await tools.screen.dismiss(params.key, "due");`,
          `if (params.answer === "later") {`,
          `  await tools.schedule.once("+30m", "fire", { id: params.key }, { id: params.key + ".later" });`,
          `  return "later";`,
          `}`,
          `await tools.store.patch("/items/" + i, { done: items[i].done + 1, last: ctx.now });`,
          `await tools.screen.show("done", { key: params.key, state: { text: items[i].text } });`,
          `await tools.schedule.once("+10m", "clear", { key: params.key }, { id: params.key + ".clear" });`,
          `if (!items[i].repeat) console.log("one-off", params.key, "done");`,
          `return "done";`,
        ].join("\n"),
      },
      clear: { code: `await tools.screen.dismiss(params.key, "done");` },
    },
    on: { "due.choose": "answer" },
  };
}

/** A small app with a toggle, a dismissable notice, a trigger and a load. */
export function lampApp() {
  return {
    manifestVersion: 1,
    id: "lamp",
    title: "Lamp",
    description: "A switch, a daily nudge and a counter that loads every ten minutes.",
    state: { on: false, nudges: 0, ticks: 0, last: null },
    widgets: {
      switch: {
        schemaVersion: 2,
        root: "widget",
        elements: {
          widget: { type: "Widget", props: { status: "calm" }, children: ["toggle", "label"] },
          toggle: { type: "Toggle", props: { on: { $state: "/on" } } },
          label: { type: "Label", props: { text: "Lamp" } },
        },
        state: { on: false },
      },
      nudge: {
        schemaVersion: 2,
        root: "widget",
        elements: {
          widget: { type: "Widget", props: { status: "notice" }, children: ["value", "label"] },
          value: { type: "Value", props: { text: { $state: "/count" } } },
          label: { type: "Label", props: { text: "Lamp nudges" } },
        },
      },
    },
    functions: {
      flip: { code: `await tools.store.set("/on", params.value);` },
      nudge: {
        code: [
          `const n = (await tools.store.get("/nudges")) + 1;`,
          `await tools.store.set("/nudges", n);`,
          `await tools.screen.show("nudge", { state: { count: n } });`,
          `await tools.screen.show("switch", { state: { on: await tools.store.get("/on") } });`,
        ].join("\n"),
      },
      seen: { code: `await tools.store.set("/last", "seen " + params.key);` },
      tick: { code: `return (await tools.store.get("/ticks")) + 1;` },
    },
    triggers: [{ at: "08:00", repeat: "daily", run: "nudge" }],
    loads: [{ run: "tick", every: "10m", into: "/ticks" }],
    on: { "switch.toggle": "flip", "nudge.dismiss": "seen" },
  };
}

/** A small app with two actions, for tool-list sizes and the "build an app through the tools" test. */
export function countdownApp() {
  return {
    manifestVersion: 1,
    id: "countdown",
    title: "Countdown",
    description: "Counts down to a moment the user names; one card, gone when it is over.",
    state: { to: null, label: "" },
    widgets: {
      card: {
        schemaVersion: 2,
        root: "widget",
        elements: {
          widget: { type: "Widget", props: { status: "calm" }, children: ["value", "label"] },
          value: { type: "Value", props: { text: { $state: "/when" } } },
          label: { type: "Label", props: { text: { $state: "/label" } } },
        },
      },
    },
    actions: {
      set: {
        description: "Count down to a moment: shows a card until then.",
        params: {
          to: { type: "string", description: 'When: "17:00", "+2h" or ISO 8601.' },
          label: { type: "string", maxLength: 24, description: "What it counts down to." },
        },
        sample: { to: "+2h", label: "Weekend" },
        code: [
          `await tools.store.patch("", { to: params.to, label: params.label });`,
          `await tools.screen.show("card", { state: { when: params.to, label: params.label } });`,
          `await tools.schedule.once(params.to, "over", {}, { id: "over" });`,
          `return { counting: params.label };`,
        ].join("\n"),
      },
      clear: {
        description: "Stop the countdown and take its card off the screen.",
        code: `await tools.call("over");\nreturn "cleared";`,
      },
    },
    functions: {
      over: {
        code: [
          `await tools.store.patch("", { to: null, label: "" });`,
          `await tools.screen.dismiss("main");`,
          `await tools.schedule.cancel("over");`,
        ].join("\n"),
      },
    },
  };
}

/**
 * "Mail count" (#139), the example app on a proxied server: the unread mail of the connection
 * `mail` as a Value, refreshed by a load every five minutes (a read tool only: it never asks),
 * and an orange card when a mail from the chosen sender arrives. "Mark read" on that card calls a
 * tool that changes things: it asks first, unless the press came from a paired shrimp on an
 * encrypted link (the press is the consent for that one call). Built against the fake server of
 * #129's tests (`connections/fake-server.ts`).
 */
export function mailCountApp(): Record<string, unknown> {
  return {
    manifestVersion: 1,
    id: "mail-count",
    title: "Mail count",
    description:
      "How many unread mails there are, kept up to date; an orange card when a mail from a chosen sender arrives.",
    state: { count: 0, sender: "robin@example.com", seen: [] },
    widgets: {
      count: {
        schemaVersion: 2,
        root: "widget",
        elements: {
          widget: {
            type: "Widget",
            props: { status: "calm", kind: "mail" },
            children: ["value", "label"],
          },
          value: { type: "Value", props: { text: { $state: "/count" } } },
          label: { type: "Label", props: { text: "Unread mail" } },
        },
        state: { count: 0 },
      },
      from: {
        schemaVersion: 2,
        root: "widget",
        elements: {
          widget: {
            type: "Widget",
            props: { status: "needs-you", kind: "mail" },
            children: ["subject", "choice", "label"],
          },
          subject: { type: "Headline", props: { text: { $state: "/subject" } } },
          choice: {
            type: "Choice",
            props: {
              options: [
                { label: "Seen", value: "seen" },
                { label: "Mark read", value: "read" },
              ],
            },
          },
          label: { type: "Label", props: { text: { $state: "/who" } } },
        },
        state: { subject: "A mail", who: "Mail" },
      },
    },
    functions: {
      refresh: {
        description: "Count the unread mail; a card for each new one from the chosen sender.",
        code: [
          'const r = await tools.mcp.call("mail", "list_unread", { max: 50 });',
          "const mails = Array.isArray(r.data) ? r.data : [];",
          'await tools.store.set("/count", mails.length);',
          'await tools.screen.show("count", { state: { count: mails.length } });',
          'const sender = String((await tools.store.get("/sender")) ?? "").toLowerCase();',
          'const seen = await tools.store.get("/seen");',
          "for (const m of mails) {",
          '  const from = String(m.from ?? "");',
          "  if (!sender || !from.toLowerCase().includes(sender) || seen.includes(m.id)) continue;",
          '  const who = from.replace(/\\s*<.*>\\s*$/, "").slice(0, 24) || "Mail";',
          '  await tools.screen.show("from", { key: m.id, state: { subject: String(m.subject ?? "A mail").slice(0, 40), who } });',
          "}",
        ].join("\n"),
      },
      answer: {
        code: [
          'if (params.answer === "read") await tools.mcp.call("mail", "mark_read", { id: params.key });',
          'await tools.screen.dismiss(params.key, "from");',
          'const seen = await tools.store.get("/seen");',
          'if (!seen.includes(params.key)) await tools.store.set("/seen", [...seen, params.key].slice(-50));',
        ].join("\n"),
      },
    },
    actions: {
      watch: {
        description: "Show a card when a mail from this sender (an address or a name) arrives.",
        params: { sender: { type: "string", maxLength: 80 } },
        sample: { sender: "robin@example.com" },
        code: 'await tools.store.set("/sender", params.sender);\nreturn { watching: params.sender };',
      },
      count: {
        description: "How many unread mails there were at the last refresh.",
        code: 'return { unread: await tools.store.get("/count") };',
      },
    },
    loads: [{ run: "refresh", every: "5m" }],
    on: { "from.choose": "answer" },
    mcpSamples: {
      "mail/list_unread": {
        data: [
          {
            id: "m1",
            from: "Robin <robin@example.com>",
            subject: "Lunch on Friday?",
            when: "09:12",
          },
        ],
      },
    },
  };
}
