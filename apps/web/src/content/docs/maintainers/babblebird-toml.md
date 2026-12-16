# babblebird.toml

An optional `babblebird.toml` at the root of the repository changes how Babblebird reads it. Everything in it is optional.

```toml
source = "en"
icon = "web/site/public/favicon.svg"
ignore = ["tools/fixtures/**"]
glossary = "packages/i18n/glossary/{lang}.tbx"

[[generated]]
lang = "sr-Latn"
from = "sr"
transform = "serbian-cyrillic-to-latin"

[[areas]]
name = "Desktop"
files = ["kestrel/ui/locales/{lang}/desktop.ftl"]

[[areas]]
name = "Website"
files = ["web/site/locales/{lang}/*.ftl"]
icon = "web/site/public/favicon.svg"

[[areas]]
name = "Taskbar"
repo = "Lantharos/Roof"
files = ["locales/{lang}/taskbar.ftl"]
```

| Key                   | What it does                                                                                              |
| --------------------- | --------------------------------------------------------------------------------------------------------- |
| `source`              | The language the project is written in. Defaults to `en`.                                                 |
| `icon`                | The project's icon, shown next to its name. Areas don't use it.                                           |
| `ignore`              | Paths to skip, added to the ones always skipped.                                                          |
| `glossary`            | Where the glossary for each language lives, as TBX. Found on its own at `**/glossary/<language>.tbx`.     |
| `[[generated]]`       | Languages whose files are made from another language's, so nobody translates them twice.                  |
| `generated.lang`      | The language that's generated, such as `sr-Latn`.                                                         |
| `generated.from`      | The language it's made from, such as `sr`.                                                                |
| `generated.transform` | How it's made. `serbian-cyrillic-to-latin` writes Serbian Cyrillic in Latin letters.                      |
| `[[areas]]`           | Areas you name yourself, in the order you list them.                                                      |
| `areas.name`          | The area's name.                                                                                          |
| `areas.files`         | The files that belong to it. `{lang}` stands for the language folder; `*` and `**` work as usual.         |
| `areas.icon`          | The area's icon. Without it, an area whose files all belong to one app or extension uses that one's icon. |
| `areas.repo`          | Another repository the area's files live in, as `owner/name`. Its `files` and `icon` are paths there.     |

## Generated languages

A generated language doesn't show up for translators. Whenever Babblebird sends a file in the language it's made from, the same commit carries that file again in the generated language, made from the whole file, so the two never drift apart. A transform Babblebird doesn't know stops `babblebird.toml` from being read, and the project's manage page says why.

## Areas from other repositories

A project can take areas from other repositories of the same owner, so one project covers an app whose parts live apart. Translators see one project; each area's strings stay in the repository they belong to. Install Babblebird on every repository named in `repo`; until then the manage page says which one is missing, and the areas it had keep their translations.

Each repository is read on its own pushes and gets its own commit or pull request with its translations, with generated languages written into it too. How each one receives them is chosen on its own on the manage page, starting from the project's choice. Credits come from that repository's history, people who can push to it review its areas, and its own workflows can send [screenshots](/docs/screenshots). The glossary, `source`, `ignore` and generated languages come from this file only, and only files an area names are taken from another repository. Moving an area's files to another repository without changing their English keeps their translations.

Files no area claims are grouped as described in [Areas and icons](/docs/areas-and-icons). Changes to `babblebird.toml` are picked up with the next push.
