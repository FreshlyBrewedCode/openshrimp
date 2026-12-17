// Alternate integration for a host that starts its own SDK session.
import { query } from "./sdk.mjs";

const name = process.argv[2];
let called = false;
for await (const event of query({
  prompt: "Run synthetic check",
  options: {
    pathToClaudeCodeExecutable: "/tmp/claude",
    model: "haiku",
    settingSources: [],
    strictMcpConfig: true,
    persistSession: false,
    tools: [name],
    canUseTool: async (tool, input) => {
      if (tool !== name || called) throw new Error("Unexpected callback");
      called = true;
      if (tool === "Bash") return { behavior: "deny", message: "Not now" };
      return {
        behavior: "allow",
        updatedInput: {
          ...input,
          answers: { "Which fruit?": "Peach tart", "Which sides?": "Rice, Peas" },
        },
      };
    },
  },
})) {
  if (event.type === "result" && event.is_error) throw new Error("SDK run failed");
}
if (!called) throw new Error("No callback");
