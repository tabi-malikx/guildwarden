# Assets not included in this repository

Binary/runtime files from the working copy are excluded from the public snapshot:

- `assets/DejaVuSans.ttf` — DejaVu Sans font used for KvK stat cards (license text kept in `assets/DejaVu-font-license.txt`). Download DejaVu Sans and place it at that path, or point the card renderer at another font.
- `examples/kvk-example.xlsx` — example KvK workbook. Upload your own staff workbook in Discord instead.
- `data/guardian.sqlite` — live runtime database with real server data. A fresh database is created on first run.
- `.env` — real bot token and IDs. Copy `.env.example` to `.env` and fill in your own.
- `api/.env` — real Discord client secret and session secret for the dashboard API. Copy `api/.env.example` to `api/.env` and fill in your own.
- `dashboard/assets/augusta-emblem.webp` and `dashboard/assets/augusta-poster.webp` — dashboard logo/hero artwork. The dashboard HTML references them at those paths; supply your own images there or adjust the references.
