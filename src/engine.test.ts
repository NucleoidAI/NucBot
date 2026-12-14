import { expect, test } from "bun:test"
import { defaultModel, engineConfig } from "./engine.ts"

const parse = (env: NodeJS.ProcessEnv) => JSON.parse(engineConfig(env))

test("OpenCode Go is used when its key is set", () => {
  const config = parse({ OPENCODE_API_KEY: "k", OPENROUTER_API_KEY: "k" })
  expect(config.model).toStartWith("opencode-go/")
  expect(config.small_model).toStartWith("opencode-go/")
  expect(config.enabled_providers).toEqual(["opencode-go", "openrouter"])
})

test("OpenRouter is used when only its key is set", () => {
  const config = parse({ OPENROUTER_API_KEY: "k" })
  expect(config.model).toBe("openrouter/anthropic/claude-sonnet-5.5")
  expect(config.enabled_providers).toEqual(["openrouter"])
})

test("NUCBOT_MODEL picks the model and enables its provider", () => {
  const env = { OPENCODE_API_KEY: "k", NUCBOT_MODEL: "opencode/claude-sonnet-5-5" }
  const config = parse(env)
  expect(defaultModel(env)).toBe("opencode/claude-sonnet-5-5")
  expect(config.model).toBe("opencode/claude-sonnet-5-5")
  expect(config.small_model).toBe("opencode/claude-sonnet-5-5")
  expect(config.enabled_providers).toEqual(["opencode-go", "opencode"])
})

test("NUCBOT_SMALL_MODEL overrides the small model and Linear is still added", () => {
  const config = parse({ OPENCODE_API_KEY: "k", NUCBOT_SMALL_MODEL: "opencode-go/glm-5.3-flash", LINEAR_API_KEY: "l" })
  expect(config.small_model).toBe("opencode-go/glm-5.3-flash")
  expect(config.mcp.linear.headers.Authorization).toBe("Bearer l")
  expect(config.default_agent).toBe("nucbot")
})
