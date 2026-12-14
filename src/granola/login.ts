import { GranolaAuth, granolaAuthFile } from "./auth.ts"
import { GranolaMcp } from "./upstream.ts"

const auth = new GranolaAuth(granolaAuthFile())
const command = process.argv[2] ?? "login"

async function main() {
  if (command === "logout") {
    await auth.logout()
    console.log("Signed out of Granola")
    return
  }
  if (command === "status") {
    const session = await auth.load()
    if (!session) {
      console.log("Not signed in to Granola. Run: bun run granola:login")
      process.exitCode = 1
      return
    }
    await auth.token()
    const tools = await new GranolaMcp(auth).tools()
    console.log(`Signed in to Granola as ${session.name ?? session.email ?? "an unknown user"}${session.email ? ` (${session.email})` : ""}, ${tools.length} tools available`)
    return
  }
  if (command === "tools") {
    console.log(JSON.stringify(await new GranolaMcp(auth).tools(), null, 2))
    return
  }
  if (command !== "login") {
    console.log("Usage: bun run granola:login [login|status|logout]")
    process.exitCode = 2
    return
  }
  const session = await auth.login((code) => {
    console.log("")
    console.log(`Open ${code.verification_uri_complete ?? code.verification_uri} in any browser`)
    console.log(`and confirm the code ${code.user_code}. It expires in ${Math.round(code.expires_in / 60)} minutes.`)
    console.log("")
    console.log("Sign in with the Granola account NucBot should read as. Waiting…")
  })
  console.log(`Signed in to Granola as ${session.name ?? session.email ?? "an unknown user"}${session.email ? ` (${session.email})` : ""}`)
  console.log(`Saved to ${auth.file}`)
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
