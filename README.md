# Soldat Map Studio

For the maps of **Soldat** and **OpenSoldat** (`.pms`): browse a collection of thousands of maps, see them exactly as the
game draws them, edit and repair them, sort out copies, pack them for a server, and let a network trained on your own maps
draw new ones. The program runs on your own computer and opens in the browser at `http://127.0.0.1:4321`. Nothing is sent to
the internet. It speaks English and Polish, and you can add a language of your own in **Settings → Language**.

![The map editor with a map the program has drawn: green is the ground both teams can get to](https://raw.githubusercontent.com/TryHackX/SoldatMapTool/main/.github/pictures/editor.jpg)

| The library | A map drawn by the Map AI |
| --- | --- |
| ![List, map and details of a collection](https://raw.githubusercontent.com/TryHackX/SoldatMapTool/main/.github/pictures/library.jpg) | ![A Capture the Flag map drawn by the network](https://raw.githubusercontent.com/TryHackX/SoldatMapTool/main/.github/pictures/ai-map.jpg) |

## Install and start

### Windows, ready to use

1. Download `SoldatMapStudio-…-windows-x64.zip` from the
   [latest release](https://github.com/TryHackX/SoldatMapTool/releases/latest) and unpack it into a folder of its own.
   Nothing else has to be installed.
2. Double-click **`Start Soldat Map Studio.bat`**. Keep the black window open: closing it ends the program.
3. Soldat is found by itself in your Steam libraries. If it lies somewhere else, choose the folder in **Settings**.

### Windows and Linux, from the source

You need [Node.js](https://nodejs.org) 22.13 or newer (`node --version` tells; on Linux
[nvm](https://github.com/nvm-sh/nvm) is the easiest way to a new one).

```bash
git clone https://github.com/TryHackX/SoldatMapTool.git
cd SoldatMapTool
```

- **Windows:** double-click **`Start Soldat Map Studio.bat`**.
- **Linux:** `./start.sh` (stop it with `Ctrl+C`).
- **By hand, on any system:** `npm install`, `npm run build`, `npm start`.

The first start installs the libraries and builds the interface, which takes a few minutes once. The browser needs WebGL2:
Edge, Chrome, Chromium and Firefox have it.

On Linux the buttons that choose a folder need `zenity` or `kdialog`, the ones that open a folder `xdg-utils`; paths can also
be typed in. Soldat from Steam (Proton, also Flatpak) is found by itself. For OpenSoldat choose the folder that holds `maps/`,
`scenery-gfx/` and `textures/`.

### Updating

- **Download:** end the program and unpack the new ZIP over the old folder. **Git:** `git pull`. Then start as always:
  new libraries and the interface are put in place by themselves.
- Your work lies in `data/` and `exports/`, which no update touches. A newer version may convert its files and keeps the old
  ones beside them; copy `data/` first if you want to be able to go back.
- The first start after an update may read every map once more (about 15 seconds for 13,500 maps).

## What it does

- **Library**: tens of thousands of maps by game mode, prefix and category, with a search such as
  `ctf props>300 tex:ananas`, tags, favourites, stars, missing files, duplicates, maps the program changed and maps the game will not
  load. A set of filters can be saved under a name, and the keys **1–5** and **X** rate or exclude the open map right in the list. Every scenery picture leads
  to all maps that have it.
- **Exact view** (WebGL2): the drawing order, edges, weather and moving pictures of Soldat 1.7.1, with polygon types, spawn
  points, flags, colliders and bot paths on top. Two maps side by side or with a slider, and a list of what differs.
- **Editor**: polygons and their corners, all 26 polygon types, scenery, spawn points, colliders, bot paths and map settings, with
  unlimited undo, both halves of a symmetric map edited at once, named groups of objects that are moved, hidden and
  locked as one thing, a live check that repairs everything safe with one click, scenery found by what it shows ("wooden
  bridge"), a see-through overlay to build after (a drawing of the Map AI, or a photo of your own sketch without its paper), a
  picture turned into polygons where it lies on the map, projects and recovery drafts, and the last ten saves of every map to go
  back to. A soldier walks the map as in the game, colours show where he can get to, and one click smooths ground that would hold
  him. Paths for bots are laid on their own, as a start to improve. The right button offers what can be done with the object under
  the pointer, as it does with a map of the list. **F1** lists the keys.
- **Ctrl+K** finds every command, in the library also any map by its name. **Settings → Problems** says what is wrong, what
  works on this computer, and restarts the program. **Alt+Shift** and a click correct a text where it stands.
- **Map AI**: draws whole maps for a game mode with networks trained on your own library, one at a time or many over night. It needs a trained model: see
  [MAP-AI.md](MAP-AI.md).
- **Tunnels**: draws a climb route with obstacles and has a simulated soldier try it.
- **Map Workshop**: repairs scenery sizes that Soldat 1.7.1 stretches (`_f`), merges hundreds of sceneries into a few layers
  (`_o`), makes an archive with files of its own (`_a`), writes copies without missing scenery (`_m`) and protects walls with
  thin deadly strips (`_g`). One map or a whole list; what gets replaced is backed up first.
- **Clean-up**: finds the same map under another name and sorts the pairs by what differs, so that the easy ones go in one step
  (in the comparison **V** swaps the two maps while it is held and **C** goes to the next change), unused scenery and wrong letter case (Linux). Deleted maps lie in the
  **Bin** with their picture, stars and category; **Undo** or the bin brings them back, and only a click there deletes them for good.
  **Faults in maps** finds what no picture shows, such as walls players walk through and holes inside walls, and writes repaired copies.
- **Packs for a server**: the ticked maps or all that a filter shows, as ZIP, folder or `.smap`, without the files every player has, with a map list and checksums. **Make
  ready for a server** repairs copies of the ticked maps, checks and packs them in one go.
- **Clean archive**: turns a whole old collection into a tidy copy with everything its maps need: [guide](CLEAN-ARCHIVE.md).
- **Screenshots**: a whole map at 100 or 200 %, one or all of them, also without its background, many maps on one sheet, short
  films with moving scenery and weather, and copying to paste a picture elsewhere.
- **New maps**: drop a downloaded ZIP, RAR or 7z on the window and see only the maps you do not have, with pictures; the ones you
  tick go into the game folder, where nothing is replaced, and one undo takes them out again, for 30 days also from this window. Maps and sceneries you copy into your
  folders yourself show up without a refresh.

Copies made by the program carry an ending (`_e` for the editor), and an original is only replaced when you agree.

## Your own language

The program speaks English and Polish. Another language is made of the English texts, in the program or in a text editor:

1. **Settings → Language** has the way to the page of the languages, which needs no password. Add yours with its name and code, for
   example Deutsch and `de`.
2. Write your words beside the English ones there. Or choose **Save the English texts as a pattern**: a file with every text, its key,
   the English words and an empty place for yours. Fill in as much as you like and load the file with the arrow beside your language, as
   often as you want. What has no words yet is shown in English.
3. What stands in curly brackets, such as `{name}`, is filled in by the program and has to stay. A text that counts something has a
   form for each kind of number your language knows.

The file also has `search` (words to find sceneries by what they show), `filters` (names of the filters in the map search, `width` or
`is:fav`), `folders` (folders for screenshots and packs) and `marks` (words that mark a copy or a draft in a file name), each with its
words separated by commas. A single text is also corrected where it stands, in English too: hold **Alt** and **Shift** and click it.

Your words lie in `data/languages/` and stay there when the program is updated. To give a language to everybody, copy
`languages/en.json` to `languages/<code>.json`, change `name` and `locale` and put your words in the place of the English ones; the
keys stay. `node scripts/texts.mjs check --lang <code>` says what is missing or damaged.

## Your data

| Folder | What lies there |
|---|---|
| `data/` | settings, ratings, categories, tags, drafts, earlier saves of maps, backups (`data/backups/`), logs, and what the AI has learned (`data/generator/`) |
| `exports/` | packs, screenshots and maps you do not save into the game folder |

Ratings, categories, tags, corrections and settings are copied by themselves on every day you work. In **Settings → Copies of
your work** choose a second folder on another disk, and put a copy back from there. Both folders stay on your computer. The
server answers only on `127.0.0.1` and refuses requests of other websites; the page for the AI training asks for a password.

## When something does not work

- **"Node.js not found" or "no built-in node:sqlite module"**: install Node.js 22.13 or newer and open a new window.
- **The port is in use**: another program uses 4321. Set another one: `$env:PORT=4400; npm start` in PowerShell,
  `PORT=4400 ./start.sh` on Linux. When it is Map Studio itself, a second start opens the running one.
- **No picture of the map**: the browser needs WebGL2, test it at <https://get.webgl.org/webgl2/>.
- **The interface hangs after an update**: **`Restart Soldat Map Studio.bat`**, on Linux `bash restart.sh`.
- **The password for the training is lost**: `node scripts/restart.mjs --reset-admin` while the program runs.

## For developers

| Command | What it does |
|---|---|
| `npm run dev` | server and interface with reload at `http://localhost:5173` |
| `npm test`, `npm run typecheck` | tests (`node:test`) and types |
| `node scripts/texts.mjs` | makes keys for new texts, sets, finds and checks the texts of a language |
| `node scripts/portable.mjs` | makes the download for Windows from the last commit |
| `npm run quality:climb`, `npm run quality:history` | checks of the tunnels and of undo on large maps |

The server is in `src/server` (Express 5, `node:sqlite`, `sharp`), the interface in `src/client` (React 19, Vite, Tailwind,
WebGL2), what both share in `src/shared` (`.pms` reader and writer, limits of the game, movement of the soldier). Behaviour of the
game is checked against the OpenSoldat sources: [THIRD-PARTY.md](THIRD-PARTY.md).

The code names a text by its key, `t('keep_both')`, and `languages/en.json` holds the English words of every key; a key that is
not there does not pass the type check. A new text gets its key with `node scripts/texts.mjs new "Keep both"` and its words with `set`.
What is stored or sent as a finished English sentence, such as the reason a training ended, comes from `inEnglish('key')` and is put into
the chosen language when it is shown; when its English words change, the old sentence goes to `languages/earlier-keys.json`. English
stays in the code only for what is no part of the interface: what the start and the training print in the terminal, log files, the
report files of a clean archive, and errors that only a mistake in the program can cause.

## More to read

[Map AI and training](MAP-AI.md) · [Clean archive](CLEAN-ARCHIVE.md) · [Finding similar maps](SIMILAR-MAPS.md) ·
[AI for developers](scripts/ai/README.md) · [Changelog](CHANGELOG.md)

## License

You may use the program for any purpose, also commercially. Every modified version and every project that uses code or other
parts of it must name **TryHackX** as a co-author, with a link to this repository: [LICENSE](LICENSE). Soldat and OpenSoldat
belong to their authors; this project is not officially connected with them.
