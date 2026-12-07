# GeoNames build inputs

Per-country dumps (`RO/NG/HU/EE/LV/LT.txt`) + `countryInfo.txt` (ISO → geonameid, names, languages for every country; the source of all country nodes) + language-tagged `alternateNamesV2.txt`, from
<https://download.geonames.org/export/dump/>. Consumed by `location-store.ts` to build
the dataset (`npm run build:dataset`).

`alternateNamesV2.txt` (~742 MB) is git-ignored; fetch it (and refresh the dumps) with:

    bash packages/gazetteer/scripts/download-geonames.sh

`SOURCES.json` records the SHA-256 of each input (written by the download script, checked by
`npm run inputs:verify` and warned on by `build:dataset`). Commit it whenever inputs change.
`alternateNamesV2.txt` must keep exactly that file name.
