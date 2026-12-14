import os from "node:os"
import path from "node:path"
import type { GitHubAccount } from "../github/account.ts"

export async function coderEnv(base: NodeJS.ProcessEnv, github: GitHubAccount): Promise<NodeJS.ProcessEnv | undefined> {
  const token = await github.token()
  if (!token) return undefined
  const user = await github.user().catch(() => undefined)
  const home = base.HOME ?? os.homedir()
  const env: NodeJS.ProcessEnv = {
    ...base,
    GH_TOKEN: token,
    GH_PROMPT_DISABLED: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: "credential.https://github.com.helper",
    GIT_CONFIG_VALUE_0: "",
    GIT_CONFIG_KEY_1: "credential.https://github.com.helper",
    GIT_CONFIG_VALUE_1: "!gh auth git-credential",
    XDG_DATA_HOME: path.join(home, ".local", "share", "nucbot-coder"),
    XDG_STATE_HOME: path.join(home, ".local", "state", "nucbot-coder"),
  }
  if (user) {
    const email = `${user.id}+${user.login}@users.noreply.github.com`
    Object.assign(env, { GIT_AUTHOR_NAME: user.login, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: user.login, GIT_COMMITTER_EMAIL: email })
  }
  return env
}
