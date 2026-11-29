# Hacking

## Preparation

- run `git submodule update --init`
- run `npm install --legacy-peer-deps`

## Start the test project

- run `npm run start-playground-plain`

## Chrome extension

- run `npm run start:chrome`
- Go to `chrome://extensions`, check "developer mode", and click "Load
  unpacked extension", and select directory `lib/chrome`

## Firefox extension

- run `npm run start:firefox`
- Go to `about:debugging`, check "Enable add-on debugging", and click "Load Temporary Add-on", and select file `lib/firefox/manifest.json`

## Build the Firefox add-on from source

The add-on is bundled with webpack, so addons.mozilla.org asks for the source code.
`npm run build:firefox-source` puts the committed source code of `HEAD` into
`lib/firefox-source.zip` (uncommitted changes are not included). `npm run release`
does this for you.

To build the add-on from that source code (macOS or Linux, Node.js 20 or later, npm 10 or later):

```sh
npm ci --legacy-peer-deps
npm run build:firefox
```

The add-on is written to `lib/firefox/`, and the zip to `lib/firefox.zip`.
