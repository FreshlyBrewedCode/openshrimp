# Round 11: the phone app becomes useful

> A design round for the phone app, part of the epic
> [#182](https://github.com/FreshlyBrewedCode/openshrimp/issues/182). Today the app pairs, answers
> questions and shows connections and approvals. This round draws what makes you open it: talking
> to the shrimp, reading what it sent you, every setting, a new connection without a command.
>
> **Not decided yet.** Everything here is a recommendation for the owner to judge
> ([For the user to judge](#for-the-user-to-judge)). No code, token or catalog changes. The
> rendered boards win over this text on how things look.
>
> **Taken as decided:** the Ember language and its parts (round 6); phones are added from the
> command line; a question is the orange pane on Home; notifications for questions are off by
> default and use general words; the update screens (round 10); the phone never approves a hub's
> firmware key.

**The rule behind all of it:** the device's screen stays the main thing. The app is for when the
small screen is not enough, or when you want to go deeper. It does not push text at you.

## The boards

Look at them in this order. All words, names and reports in them are invented.

| Board                                    | What it shows                                                                  |
| ---------------------------------------- | ------------------------------------------------------------------------------ |
| [`R11Shape`](png/R11Shape.png)           | 1 · two shapes for the app, on the same four moments                           |
| [`R11Talk`](png/R11Talk.png)             | 2 · one conversation from start to end, and what the shrimp shows meanwhile    |
| [`R11TalkEdge`](png/R11TalkEdge.png)     | 2 · misheard, typed, no microphone, hub away, someone else talking, large text |
| [`R11Sent`](png/R11Sent.png)             | 3 · a report: the notification, the page, where it waits, how it leaves        |
| [`R11Settings`](png/R11Settings.png)     | 4 · seven categories, three worked examples, a table of every setting          |
| [`R11Connect`](png/R11Connect.png)       | 5 · a connection from its address to "Connected", and what can go wrong        |
| [`R11Apps`](png/R11Apps.png)             | 6 · what an app does, and what the shrimps showed lately                       |
| [`R11Desktop`](png/R11Desktop.png)       | 7 · all of it in a desktop window                                              |
| [`R11Dark`](png/R11Dark.png)             | 8 · nine screens in dark                                                       |
| [`R11TrueHome`](png/R11TrueHome.png)     | Home at a phone's real size, to look at on a phone                             |
| [`R11TrueTalk`](png/R11TrueTalk.png)     | an answer at a phone's real size                                               |

The screens are in `r11-phone.cjs`, the boards in `r11-boards.cjs`.

## The recommendations in short

| Moment               | Recommended                                                                       |
| -------------------- | --------------------------------------------------------------------------------- |
| the app's shape      | **A**: Home as today, plus one wide key "Hold to talk" and a row "Sent to you"    |
| talking              | hold, speak, let go; one short answer in a bubble; what it heard stands on top    |
| which shrimp hears   | none: the phone counts as a device of its own, the desk shows nothing of the talk |
| typing               | always there, behind one quiet key                                                |
| a long answer        | becomes a thing it sends you, never a long bubble                                 |
| a thing it sent      | one notification, one page, gone seven days after you read it unless you keep it  |
| settings             | seven categories; a shrimp's own settings stay with the shrimp                    |
| a new connection     | address, what it can do, sign in; programs stay at the hub's computer             |
| what was shown today | "Lately" under Shrimps, empty again every morning                                 |
| a desktop window     | nothing new: the list beside the place                                            |

# 1 · The shape

**A · The stack, with a key to talk (recommended).** Home stays the list it is. It gains a wide
key "Hold to talk" at the bottom and one fixed row, "Sent to you". The order of the rows never
changes: a question on top, then Shrimps, Sent to you, Apps, Connections, Settings.

**B · The shrimp first.** The app opens on the shrimp, ready to listen. The list is behind a key
on the left. Questions and news show as a pane above the shrimp.

**Why A.** You mostly open the app because something waits. A shows it at once, and talking is
one hold away in the same second. B puts a second shrimp in your pocket, which competes with the
one on the desk. It hides the state behind a key. And it grows badly: every new thing must
squeeze in above the shrimp.

**What B does better.** It feels alive and invites you to talk. A keeps that for the moment you
hold the key: then the shrimp comes up.

Only two are drawn, because only two are honest. Tabs were turned down in round 6, and a place
called "Chat" would make this a chat app.

**The headline on Home** says the most important thing: "Needs you", else "Updating" (round 10),
else "News for you", else "All calm".

# 2 · Talking

**Start to end** ([`R11Talk`](png/R11Talk.png)):

1. **Hold the key and speak.** The shrimp comes up with the same bars as on the device. Let go
   and it is sent. Slide your thumb away and nothing is sent. Or tap, speak, and tap again: the
   same as on the device, and the way for anyone who cannot hold.
2. **It thinks.** What it heard stands on top, so a mistake shows before the answer does.
3. **The answer.** One bubble, as short as on the device. It stays: you hold the phone, so no
   time runs out.
4. **You go on.** Hold again. Its last words stay on top while you speak. The microphone never
   opens by itself on the phone.
5. **It needs your Yes.** The whole screen turns orange, as decided. For the first 0.4 s the keys
   do nothing, so a thumb on its way to talk does not answer.
6. **Done.** It says what it did. "Earlier" holds what was said on this phone today.

**Which shrimp hears it: none.** The phone is a device of its own with a bigger screen. There is
one assistant with one memory of the day, so you can start at the desk and go on outside. The
answer comes back where you spoke. The shrimp on the desk shows nothing of the talk, the same as
one shrimp shows nothing of a talk at the other. It only shows what the talk made, such as a
reminder.

**A question asked during a talk on the phone** is asked on the phone. If you close the app or
the link drops, the shrimp takes the question over, and the notification goes out if it is on.

**When it does not work** ([`R11TalkEdge`](png/R11TalkEdge.png)):

- **Misheard:** tap the sentence, fix the word, send it again.
- **Typing:** the keyboard key on the right. The answer comes back in the same bubble.
- **The microphone:** the shrimp asks first, then the phone does. If you said no once, the page
  says where to change it and offers typing.
- **The hub is away:** the key says so and does not listen. Nothing is kept to be sent later.
- **It drops halfway:** "I lost the connection. One moment.", with the device's own words after.
- **Someone talks at the desk:** "I'm talking at Desk. One moment." The key comes back by itself.
- **More than a bubble holds:** one line as the answer, the rest as a thing to open.

**This bends one rule of round 6.** There the shrimp appears on the phone only in the first run
and the hand-over. Being spoken to is one more such moment. It leaves with the conversation.

# 3 · A thing it sent

([`R11Sent`](png/R11Sent.png))

- **It arrives** as one notification: "Your assistant sent you something." With "Show the text"
  on, it shows the title and no more. The desk says "It's on your phone."
- **It opens** as one page in the app's own type: the answer first, then how it got there, a
  picture, links. A link always says where it leads. Pictures come through the hub, so no website
  learns that you read it.
- **You go deeper by asking.** The page's key is the talk key, "Ask about it".
- **It can come on a schedule.** An app sends it ("Weekend plan", Fridays at 17:00). The list
  shows what is coming and which app is behind it.

**Why it never fills up:**

- A thing goes seven days after you read it. "Keep" lets it stay.
- A series is one thing: the new plan replaces the last one, unless you kept it.
- Twenty unread at most. Then the assistant is told, and it tells you.
- It sends only what you asked for: an answer too long, a report, or an app you let do it.
- No number on the app's icon.

**Simple on purpose:** text, headings, lists, pictures, links. No forms, no buttons from the
assistant. Forms can come later on the same page.

# 4 · Settings

([`R11Settings`](png/R11Settings.png), with a table of every setting the hub has today)

| Category          | What is in it                                                                |
| ----------------- | ---------------------------------------------------------------------------- |
| **Assistant**     | the model, how hard it thinks, the model for small jobs, its tools (locked)  |
| **Voice**         | the languages, words it should know, how long an answer stays on the shrimp  |
| **Agents**        | headlines on or off, written from what, in your words, one grid or one each  |
| **Notifications** | questions, things sent, show the text, send a test                           |
| **Phones**        | the paired phones and browsers; remove one; adding stays at the command line |
| **Updates**       | as in round 10                                                               |
| **This hub**      | its name, time zone, secrets, where it listens, what leaves it               |

Every row says what is set now, so most visits end on the list. What only the hub's computer may
change is shown with a lock and says where to change it.

**A shrimp's own settings** (name, motion, brightness, when it goes dark) are on its page under
Shrimps. You look for them at the thing.

**The three worked examples:**

- **A new name.** One field. Nothing has to be paired again. A name in use is refused with a
  reason. A shrimp's name has 24 letters at most, a hub's 40.
- **How hard it thinks.** Low, Medium, High under the model, with one line on what it costs you.
  The steps come from the model; a model without steps shows no control. It applies from the next
  sentence, with an undo.
- **The headline style** ([#213](https://github.com/FreshlyBrewedCode/openshrimp/issues/213)).
  Written from all you typed or only the first line, with the privacy sentence right there. Your
  own words for the style, and "Try it" shows the last headline written that way before you save.

# 5 · A new connection

([`R11Connect`](png/R11Connect.png))

1. **Where is it?** You paste the server's address.
2. **What it can do.** What only reads, what changes things, and where you sign in. You see this
   before you let it in.
3. **Sign in** on the provider's own page. Your password never comes to the app.
4. **Connected.** You land on its approvals (reading runs, changing asks) and one sentence to try.

**Other ways in:** a key you type once and nobody can read back; a provider that wants your hub
registered first, with three steps you can do in two sittings; a program, which can only be set up
at the hub's computer, with the line ready to copy.

**When it fails:** a wrong address, no answer, you stopped or it took too long, only half allowed,
signed out weeks later. Each says what happened and what to do, and nothing is left half done.

**One honest gap.** Today the provider sends the browser back to an address that only works on
the hub's computer. From a phone you then have to copy that address into the app. The board draws
this as the way out, not as the normal way. The normal way needs the hub's own https address as
the return address.

# 6 · Apps, and what you missed

([`R11Apps`](png/R11Apps.png))

- **An app's page** says in a sentence what it does, when it runs, what it may reach and what it
  made. "Change it" talks about this app. If it stopped, it says why and what happens next.
- **Lately**, under Shrimps: what is on the shelf, with "Show" to bring it back, and what is gone
  today. It is empty again every morning.

# 7 · A desktop window

([`R11Desktop`](png/R11Desktop.png)) The built rule carries everything: what you opened stands
beside the list you opened it from. The conversation is the opened place. Asking about a report
puts the report on the left and the talk on the right, without a layout of its own. While a
conversation is open, the list hides its own talk key: there is only ever one.

# How the app grows with the project

- **A new thing the hub can do** gets its setting in one of the seven categories, not a new row
  on Home. Home has five fixed rows.
- **A new kind of content** (a form, a map) becomes a new part of the sent page.
- **A new service** is a connection, and its tools show up by themselves.
- **A new app** explains itself on the same app page.
- **A new device** with other settings brings them to its own page under Shrimps.
- **Later, other people:** names and permissions per person
  ([#296](https://github.com/FreshlyBrewedCode/openshrimp/issues/296)) fit under Phones.

# Against the principles

- **1, glanceable.** The detail moves to the phone. The desk only points at it.
- **5, safe by default.** Reading runs, changing asks. Notifications are off until you turn them
  on. A key can be written, never read. Programs cannot be started from a phone.
- **6, bring your own brain.** The thinking steps come from the model and may be absent.
- **7, no cloud.** Talk goes to your hub. The text of a report leaves it only when you open it. A
  notification passes the phone maker's push service, encrypted, as it does today.
- **8, approachable.** "MCP" appears on one screen, because the page you copy from says it too.
- **9, not noisy.** Orange only for your turn. News is two ink lines, and the shrimp comes up only
  while you talk.

# What it needs from the hub

Nothing here exists yet unless it says so. Sizes are rough: **small** is one pull request,
**medium** two or three, **large** a stack of its own.

| Part                             | In plain words                                                                                                                                                               | Size   |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| **More settings**                | the phone may read and change the headline source and style, "try it", the agents view, the language, the words to know                                                      | medium |
| **How hard it thinks**           | the hub asks the model's program which steps it has, and sets one. The Claude Code adapter in use has this option; the hub sets its mode the same way today                  | small  |
| **Names**                        | a label for the hub and for each shrimp, beside the fixed name that the keys hang on; removing a phone from another phone                                                                                         | small  |
| **Sent things**                  | a tool for the assistant and for apps, a store with a limit and an end date, pictures fetched by the hub, the list and the page for the phone, a second kind of notification | large  |
| **Talking by text**              | the phone starts a turn, hears "thinking", gets the answer, and is asked the questions of that turn                                                                          | medium |
| **Talking by voice**             | the phone's sound goes over the link to the hub's speech to text (30 s at most today, [#295](https://github.com/FreshlyBrewedCode/openshrimp/issues/295)), with a cancel      | medium |
| **Adding a connection**          | look at an address, add, remove, write a secret, never read one ([ADR 0014](../../adr/0014-the-phone-app-and-the-hub.md) left this open)                                          | medium |
| **The return from a sign-in**    | the hub's own https address as the return address, so the browser comes back by itself                                                                                       | medium |
| **Apps and Lately**              | an app's details and last results; what left the screens today                                                                                                               | small  |
| **A shrimp's settings**          | a message that lets the hub set brightness, motion and sleep; the firmware has to learn it                                                                                   | medium |

**Not checked yet, and worth a look before building:**

- Whether an iPhone asks for the microphone again every time in an app added to the home screen.
- Whether the browser returns into the installed app after a sign-in, or into a normal tab.
- Whether a change of the thinking steps applies to a running conversation without starting it anew.

# The order

Each piece helps on its own, and the app can stop after any of them.

1. **The settings that only need a screen:** headlines, how hard it thinks, names.
2. **Sent things** and their notification. It is the app's strongest reason to exist, and long
   answers need it.
3. **Talking by text.** The whole conversation with its questions, without the microphone.
4. **Talking by voice.** The wide key on Home arrives with it.
5. **Adding a connection**, first with the copied return address, then without it.
6. **An app's page and Lately.**
7. **A shrimp's own settings**, with a firmware release.

Pieces 2 and 3 can be built side by side. Voice comes after text only because it builds on it; the
key "Hold to talk" does not show before voice works.

# For the user to judge

1. **The shape:** Home with a key to talk (A), or the shrimp first (B)? Recommended: **A**.
2. **May the shrimp come up on the phone while you talk?** Recommended: **yes, only then**.
3. **Does the desk stay quiet while you talk on the phone,** and take a question over only when
   you close the app? Recommended: **yes**.
4. **Do sent things go seven days after you read them,** unless you keep them? Recommended:
   **yes**.
5. **Does "Earlier" show only what was said on this phone,** or also at the desk? Recommended:
   **only this phone**; anyone in the room can talk at the desk.
6. **May the phone add a connection and enter its key?** Recommended: **yes** for addresses,
   **no** for programs on the hub's computer.
7. **Which piece first after the small settings:** sent things, or talking? Recommended: **sent
   things**.

# What was left out

- A chat history, a search, a feed of everything. The app would turn into a chat app.
- Arranging the shrimp's widgets from the phone. The shrimp decides its layout.
- Answering out loud. The answers are bubbles today; when the shrimp learns to speak, the phone can
  too.
- Forms on a sent page: later, on the same page.
- A list of well-known services to connect: it can stand above "Add one" later.
- Adding a phone from a phone: it stays at the command line, as decided.
- Round 10's update screens: they stay as drawn there, and are not drawn again.
