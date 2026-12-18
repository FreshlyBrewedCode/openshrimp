import type { PageSummary } from "@openshrimp/protocol";
import type { Page } from "@openshrimp/schema";

const day = 86_400_000;

/** Round 13's letter, a narrow comparison and a short note. All invented. */
export function sentFixture(now: number): { summary: PageSummary; page: Page }[] {
  const pages: Page[] = [
    {
      schemaVersion: 1,
      title: "A quieter swim",
      parts: [
        {
          id: "answer",
          type: "Text",
          markdown:
            "**Go at 8:00.** Last week, Riverside Pool was half as busy at eight as it was at seven.",
        },
        {
          id: "hours",
          type: "Comparison",
          title: "Swimmers by time",
          unit: "Swimmers",
          samples: [
            { label: "7:00", value: 24 },
            { label: "8:00", value: 12 },
            { label: "9:00", value: 18 },
          ],
          caption: "Weekday averages, 7–11 December.",
        },
        {
          id: "days",
          type: "Trend",
          title: "Swimmers at 8:00",
          unit: "Swimmers",
          samples: [
            { label: "Mon", value: 11 },
            { label: "Tue", value: 8 },
            { label: "Wed", value: 16 },
            { label: "Thu", value: 15 },
            { label: "Fri", value: 10 },
          ],
          caption: "Even on the busiest day, 16 swimmers shared eight lanes.",
        },
        {
          id: "pack",
          type: "Text",
          markdown:
            "## Before you go\n- **Use** the river gate before 9:00.\n- **Bring** a €1 coin for the locker.",
        },
        {
          id: "hours-link",
          type: "Link",
          label: "Pool hours and lane counts",
          url: "https://pool.example/hours",
        },
      ],
    },
    {
      schemaVersion: 1,
      title: "An evening swim",
      parts: [
        {
          id: "answer",
          type: "Text",
          markdown: "**Try the school pool.** It was open and empty at six yesterday.",
        },
        {
          id: "pools",
          type: "Comparison",
          title: "Swimmers at 18:00",
          unit: "Swimmers",
          samples: [
            { label: "West park outdoor pool", value: 14 },
            { label: "School training pool", value: 0 },
            { label: "North recreation centre, upper floor", value: null },
          ],
          caption: "Two pools reported on Wednesday. The north pool didn’t send a count.",
        },
        {
          id: "times",
          type: "Link",
          label: "Evening swim times and holiday closures",
          url: "https://recreation-centre.example:8443/times",
        },
      ],
    },
    {
      schemaVersion: 1,
      title: "Packing for the pool",
      parts: [{ id: "bag", type: "Text", markdown: "- Goggles\n- A towel\n- A €1 locker coin" }],
    },
  ];
  return pages.map((page, i) => {
    const readAt = i === 0 ? null : now - i * day;
    const kept = i === 2;
    return {
      page,
      summary: {
        id: `00000000-0000-4000-8000-00000000000${i + 1}`,
        title: page.title,
        sender: "Your assistant",
        sentAt: (readAt ?? now) - 120_000,
        kept,
        readAt,
        expiresAt: !kept && readAt !== null ? readAt + 7 * day : null,
      },
    };
  });
}
