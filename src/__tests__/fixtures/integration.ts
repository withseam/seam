/**
 * Integration suites skip when their emulator is unreachable, which keeps
 * local runs friendly. In CI (`SEAM_REQUIRE_INTEGRATION=1`) an unreachable
 * emulator fails the run instead, so a green build always means the suite ran.
 */
export function integrationAvailable(name: string, available: boolean): boolean {
  if (!available && process.env.SEAM_REQUIRE_INTEGRATION === "1") {
    throw new Error(`[test] ${name} is required (SEAM_REQUIRE_INTEGRATION=1) but is not reachable`)
  }
  return available
}
