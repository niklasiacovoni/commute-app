# Pendla

A personal web app for getting around Stockholm with live public transport data. It is added to an iPhone's home
screen and talks to the open APIs directly; there is no server behind it.

Work in progress. So far: a start screen with From and To, search as you type, a choice of when to travel, and
the trips found, with live times.

## Run it locally

```
node tools/serve.mjs
```

Then open http://localhost:8810. Plain HTML, CSS and JavaScript modules, no build step.

## Keys and data

The repo holds no API keys and no personal data. Keys are typed into the app's settings on the phone and stay there.

## Data and credits

- Public transport data comes from SL's open APIs and Trafiklab (trafiklab.se).
- Icons are Material Symbols by Google, under the Apache License 2.0 (`licenses/material-symbols-LICENSE.txt`).

## Tests

```
npm test
```
