import { expect, test } from "bun:test"
import { linkedRepos, readConfig } from "../src/sync/layout/config.ts"
import { detectAreas, type RepoTree } from "../src/sync/layout/detect.ts"

const treeOf = (...paths: string[]): RepoTree => ({
  tree: paths.map((path, index) => ({ path, sha: `${index}`.padStart(40, "0"), size: 1 })),
  manifests: new Map(),
})

const config = readConfig(`
[[areas]]
name = "Desktop"
files = ["kestrel/ui/locales/{lang}/desktop.ftl"]

[[areas]]
name = "Taskbar"
repo = "Lantharos/Roof"
files = ["locales/{lang}/taskbar.ftl"]

[[areas]]
name = "Shell"
repo = "Lantharos/Roof"
files = ["locales/{lang}/shell.ftl"]
`)

const luft = treeOf(
  "kestrel/ui/locales/en/desktop.ftl",
  "kestrel/ui/locales/de/desktop.ftl",
  "web/site/locales/en/site.ftl",
  "locales/en/taskbar.ftl",
)
const roof = treeOf("locales/en/taskbar.ftl", "locales/sq/taskbar.ftl", "locales/en/shell.ftl")

test("areas from another repository name it by owner and name, matched in any case", () => {
  expect(config.problem).toBeNull()
  expect(linkedRepos(config)).toEqual([{ key: "lantharos/roof", fullName: "Lantharos/Roof" }])
  expect(readConfig(`[[areas]]\nname = "A"\nrepo = "roof"\nfiles = ["x"]`).problem).toContain("owner/name")
})

test("each area takes its files only from its own repository, keeping the configured order", () => {
  const areas = detectAreas(
    new Map([
      ["", luft],
      ["lantharos/roof", roof],
    ]),
    config,
  )
  expect(
    areas.map((area) => [area.slug, area.repo, area.files?.map((file) => [...file.langs.keys()])]),
  ).toEqual([
    ["desktop", "", [["en", "de"]]],
    ["taskbar", "lantharos/roof", [["en", "sq"]]],
    ["shell", "lantharos/roof", [["en"]]],
    ["site", "", [["en"]]],
    ["translations", "", [["en"]]],
  ])
})

test("areas of a repository that couldn't be read keep their place without files", () => {
  const areas = detectAreas(new Map([["", luft]]), config)
  expect(areas.map((area) => [area.slug, area.files === null])).toEqual([
    ["desktop", false],
    ["taskbar", true],
    ["shell", true],
    ["site", false],
    ["translations", false],
  ])
})
