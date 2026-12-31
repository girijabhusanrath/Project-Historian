# Live view layouts

The web app reads these public JSON files at runtime:

- `apps/web/public/layouts/live-device-layout.json` controls the columns shown on each device's live page.
- `apps/web/public/layouts/detailed-plant-view.json` controls the custom plant table.
- `apps/web/public/layouts/plant-device-groups.json` arranges plant-page devices into named divisions.

Both are fetched with `cache: no-store`. In development, edit the files under `apps/web/public`. In production, edit the matching files in the directory served by Nginx (normally `apps/web/dist/layouts`) and refresh the browser; a web rebuild is not needed for a JSON-only layout change.

All node IDs below are numeric `device_node.id` values from PostgreSQL.

## Plant device divisions

Configure devices shown inside each named division. Plant names must match the catalog, and device names are matched without regard to letter case. Divisions and device cards follow the order in the JSON. If a device appears in more than one division, it is placed only in its first configured division. Devices omitted from all divisions stay visible in an `Other devices` section with the normal device cards. A plant with no configured divisions keeps the current ungrouped device grid.

Division headings are collapsible and start expanded. Selecting a device from plant search expands its division if needed, scrolls to the device card, focuses it, and briefly animates its outline. Opening the card continues to use the existing device page and `live-device-layout.json` configuration; hovering continues to show the live parameter preview.

```json
{
  "version": 1,
  "plants": {
    "BF-1": {
      "divisions": [
        {
          "key": "blast-furnace",
          "name": "Blast Furnace",
          "devices": ["FDR-25", "FDR-26", "Cowper-1"]
        },
        {
          "key": "power-distribution",
          "name": "Power Distribution",
          "devices": ["Transformer-1", "Switchgear-1"]
        }
      ]
    }
  }
}
```

## Device live board

Each device has an ordered list of columns. IDs within each column determine the top-to-bottom order. A node ID omitted from the layout is hidden, as requested.

```json
{
  "version": 1,
  "plants": {
    "BF-1": {
      "devices": {
        "FDR-25": {
          "columns": [[1251, 1252, 1253], [1260, 1261], [1270]]
        }
      }
    }
  }
}
```

The existing parameter name, live value, unit, and individual observation timestamp remain on each tile. Columns are displayed in JSON order. Device names and plant names must match the catalog names exactly.

## Detailed Plant View

The first table column contains each configured row header. The remaining columns are configured under `columns`. Each `rows[].cells` entry maps a column key to a node ID. The cell shows that node's parameter name, live value/unit, and timestamp. An object can be used to override the visible label. Unmapped cells remain empty.

```json
{
  "version": 1,
  "plants": {
    "BF-1": {
      "title": "BF-1 Electrical Overview",
      "rowHeader": "Equipment",
      "columns": [
        { "key": "current", "header": "Current", "width": 210 },
        { "key": "voltage", "header": "Voltage", "width": 210 },
        { "key": "energy", "header": "Energy", "width": 210 }
      ],
      "rows": [
        {
          "key": "fdr-25",
          "header": "FDR-25",
          "cells": {
            "current": 1251,
            "voltage": { "deviceNodeId": 1252, "label": "Line voltage" },
            "energy": 1253
          }
        }
      ]
    }
  }
}
```

The page only offers plants the signed-in user is authorized to view. It uses the existing plant live snapshot and WebSocket subscription, so displayed readings update as telemetry arrives.
