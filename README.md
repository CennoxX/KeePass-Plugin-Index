# KeePass Plugin Index
This repository provides a continuously updated, structured catalog of the KeePass plugins.

It collects the plugin information from the official [KeePass plugin page](https://keepass.info/plugins.html) and enriches it with additional metadata such as download links and versions from GitHub and SourceForge.

---

## Output
The result is a single file, [plugins.json](https://raw.githubusercontent.com/CennoxX/KeePass-Plugin-Index/refs/heads/main/plugins.json), containing all plugins in a normalized, machine-readable format.

### Authenticity
`plugins.json` is only written by the [update workflow](.github/workflows/updatePlugins.yaml), which builds it from keepass.info and the plugins' project pages and signs every version with a [GitHub artifact attestation](https://docs.github.com/actions/security-for-github-actions/using-artifact-attestations). Each run first verifies the existing file, so a manually modified one fails the run. To verify a copy:

```sh
gh attestation verify plugins.json -R CennoxX/KeePass-Plugin-Index --signer-workflow CennoxX/KeePass-Plugin-Index/.github/workflows/updatePlugins.yaml
```

---

## Plugin structure
Each plugin in `plugins.json` looks like this:

```json
{
  "id": "exampleplugin",
  "title": "Example Plugin",
  "shortdesc": "Short description of the plugin.",
  "authors": ["Author Name"],
  "language": ["English"],
  "description": "Full plugin description.",
  "similar": ["otherplugin"],
  "group": "Utilities",
  "sourceCode": "https://github.com/example/repo",
  "download": "https://github.com/example/repo/releases/latest/download/{major}.{minor}.{patch}.plgx",
  "website": "https://example.com",
  "updateUrl": "https://example.com/version.txt",
  "version": "1.0.0",
  "pluginName": "Example Plugin",
  "sha256": "3f2a…",
  "license": "MIT",
  "released": "2025-03-14",
  "discontinued": false,
  "icon": {
    "file": "https://raw.githubusercontent.com/CennoxX/KeePass-Plugin-Index/refs/heads/main/icons/exampleplugin.png",
    "sha256": "9b1c…",
    "license": "MIT",
    "author": "Author Name"
  }
}
```

### Fields
| Field       | Description              |
| ----------- | ------------------------ |
| id          | Unique plugin identifier |
| title       | Display name, as on the KeePass plugin page |
| shortdesc   | Brief one-line summary   |
| authors     | List of contributors     |
| language    | Supported languages      |
| description | Full plugin description  |
| similar     | Related plugin IDs       |
| group       | Plugin category          |
| sourceCode  | Source repository URL    |
| download    | Direct download link     |
| website     | Plugin homepage          |
| updateUrl   | Version check URL        |
| version     | Latest known version     |
| pluginName  | Name KeePass shows for the installed plugin (Tools → Plugins) |
| sha256      | SHA-256 of the download file for `version` |
| note        | Note or warning about the plugin |
| license     | License of the plugin as SPDX id: from GitHub or SourceForge, otherwise from the license file or source headers in the download or source archive (`NOASSERTION`: not recognized) |
| released    | Publication date of the download for `version` (`YYYY-MM-DD`) |
| discontinued | `true` if the plugin is no longer developed |
| icon        | Plugin icon: `file` (PNG URL), `sha256`, `license`, `author` (see [Icons](#icons)) |

Required are `id`, `title` and at least one of `download` and `website`. `download` and `sourceCode` may contain the placeholders `{major}`, `{minor}`, `{patch}` and `{revision}`, which are filled in from `version` (then required).

### Schema
[plugins.schema.json](plugins.schema.json) is a JSON Schema (draft 2020-12) describing this format. The generated `plugins.json` is checked against it on every update. Own plugin lists in the same format can use it too, either as an array (assign the schema in the editor) or as an object that references it:

```json
{
  "$schema": "https://raw.githubusercontent.com/CennoxX/KeePass-Plugin-Index/refs/heads/main/plugins.schema.json",
  "plugins": [
    { "id": "myplugin", "title": "My Plugin", "download": "https://example.com/MyPlugin-{major}.{minor}.plgx", "version": "1.2", "pluginName": "My Plugin" }
  ]
}
```

To check a file locally: `deno run --allow-read .github/scripts/validatePlugins.js plugins.json`

## Icons
[icons/](icons) holds a PNG icon for each plugin, [icons/icons.json](icons/icons.json) the license and author of each icon (`NOASSERTION`: unknown). The update workflow adds them as `icon` to `plugins.json`.

## License
This project is licensed under the [MIT License](LICENSE). This does not apply to the icons in [icons/](icons), see [Icons](#icons).
