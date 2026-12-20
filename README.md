# Pendla

A personal web app for getting around Stockholm with live public transport data. It is added to an iPhone's home
screen and talks to the open APIs directly; there is no server behind it.

Early work in progress: at the moment it is an empty shell.

## Run it locally

```
node tools/serve.mjs
```

Then open http://localhost:8810. Plain HTML, CSS and JavaScript modules, no build step.

## Keys and data

The repo holds no API keys and no personal data. Keys are typed into the app's settings on the phone and stay there.

## Data

Public transport data will come from SL's open APIs and Trafiklab (trafiklab.se).
