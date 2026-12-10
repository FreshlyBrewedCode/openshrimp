import { PairView } from "@openshrimp/lab/src/sim/Splash.tsx";
import type { ReactNode } from "react";
import { ASKS, askSpec, HUB_NAME, screenOf, timerSpec } from "../hub/fixtures.ts";
import { useNow } from "../hub/react.tsx";
import { useNav } from "../nav/router.tsx";
import { DevicePicture, ScreenPicture, Stage } from "../ui/device.tsx";
import { Key, Screen, Strip } from "../ui/kit.tsx";

/** The vector pairing address: the picture's QR code (a drawing of what a shrimp shows). */
const PICTURE_ADDRESS =
  "openshrimp:pair?v=1&k=11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo&s=AAECAwQFBgcICQoLDA0ODw";

const SAYS: ReactNode[] = [
  <>
    Hi, I'm your shrimp.
    <br />I show what your AI
    <br />
    is doing.
  </>,
  <>
    And I ask when it
    <br />
    needs you. Orange
    <br />
    means: your turn.
  </>,
  <>
    I live on that small
    <br />
    screen. Let's get
    <br />
    me over there.
  </>,
];

/**
 * The first run: the shrimp says the idea in three bubbles (the vision in its words), above it a
 * picture of what a shrimp shows. No headline: the bubble is the headline. Then the pairing,
 * where it stays up for the hint. One of the two places the shrimp is on the phone.
 */
export function Welcome({ step }: { step: 1 | 2 | 3 }) {
  const nav = useNav();
  const now = useNow();
  const picture =
    step === 1 ? (
      <ScreenPicture
        px={230}
        screen={screenOf("pasta", timerSpec("Pasta", now + 759_800, "Ends at 18:52"), false)}
      />
    ) : step === 2 ? (
      <ScreenPicture px={230} screen={screenOf("ask-send", askSpec(ASKS.send(now)), true)} />
    ) : (
      <DevicePicture px={230}>
        <PairView
          screen={{ kind: "code", code: "482916", right: HUB_NAME, address: PICTURE_ADDRESS }}
        />
      </DevicePicture>
    );
  return (
    <Screen
      key={step}
      kind="agent"
      name="OpenShrimp"
      right={`${step} of 3`}
      title={null}
      strip={
        <Strip back={step > 1}>
          <Key
            onClick={() =>
              nav.push(
                step < 3
                  ? { name: "welcome", step: (step + 1) as 2 | 3 }
                  : { name: "pair", first: true },
              )
            }
          >
            {step < 3 ? "Next" : "Pair"}
          </Key>
        </Strip>
      }
      over={<Stage size={200} rise={0.6} say={SAYS[step - 1]} headline />}
    >
      <figure
        aria-label={
          [
            "A shrimp showing a pasta timer",
            "A shrimp asking: Send mail to Robin?",
            "A shrimp showing its pairing code",
          ][step - 1]
        }
        style={{
          flex: 1,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          paddingBottom: 190,
        }}
      >
        {picture}
      </figure>
    </Screen>
  );
}
