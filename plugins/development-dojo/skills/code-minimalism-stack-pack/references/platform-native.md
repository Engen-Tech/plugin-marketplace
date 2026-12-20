# What the platform already ships

Look here before you add a dependency. When the native solution is not enough (old browsers, edge cases, ease of use at scale), use the library.

## HTML elements
| You think you need | The platform has |
|-|-|
| Date, time, color or range picker library | `<input type="date">`, also `time`, `color` and `range` |
| Modal or dialog library | `<dialog>` with `dialog.showModal()` |
| Accordion component | `<details><summary>…</summary></details>` |
| Progress or meter component | `<progress>`, `<meter>` |

## CSS
| You reach for JavaScript for | CSS has |
|-|-|
| Responsive font size | `font-size: clamp(1rem, 2.5vw, 2rem)` |
| Dark mode | `@media (prefers-color-scheme: dark)` |
| Responsive grid without breakpoints | `grid-template-columns: repeat(auto-fill, minmax(250px, 1fr))` |
| Sticky header | `position: sticky; top: 0` |

## JavaScript in the browser
| You think you need | The runtime ships |
|-|-|
| `query-string`, `qs` | `new URLSearchParams(location.search)` |
| `lodash.clonedeep` | `structuredClone(obj)` |
| `uuid` v4 | `crypto.randomUUID()` (HTTPS or localhost only) |
| `date-fns` format | `new Intl.DateTimeFormat(...)` |
| `clipboard.js` | `navigator.clipboard.writeText(text)` (HTTPS or localhost only) |

## Node.js
| You think you need | Node has |
|-|-|
| `mkdirp` | `fs.mkdirSync(path, { recursive: true })` |
| `rimraf` | `fs.rmSync(path, { recursive: true, force: true })` |
| `uuid` v4 | `crypto.randomUUID()` |
| `array-uniq` | `[...new Set(arr)]` |

## Python standard library
| You think you need | Python ships |
|-|-|
| `python-dateutil` for ISO dates | `datetime.fromisoformat()` |
| `pytz` | `zoneinfo.ZoneInfo("America/New_York")` |
| `attrs` for simple classes | `@dataclass` |
| A `uuid` package | `import uuid` |
| `click` for a single command | `argparse` |

## Database
| You write app code for | The database has |
|-|-|
| Pagination | `LIMIT 20 OFFSET 40` |
| Uniqueness | `UNIQUE` constraint |
| Referential integrity | `FOREIGN KEY` |
| Value ranges | `CHECK (price > 0)` |
| UUID generation | `gen_random_uuid()` (Postgres) |
