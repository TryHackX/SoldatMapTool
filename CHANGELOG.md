# Changelog

## 2.28.1 — 2026-12-26

- **Changed by the program**: under the AI categories of the library three boxes find the maps whose scenery layers were merged (`_o`), the maps repaired for
  Soldat 1.7.1 (`_f`) and the maps a clean archive gave a random ending (`_7aa8e`), with their numbers. They work together with every other filter, in saved views
  and in the ratings window. Merged layers are recognised by the pictures inside a map, whatever it is called.

## 2.28.0 — 2026-12-25

Build after a drawing of the Map AI or a sketch of your own, ground a soldier can run on, and a program whose every word stands in a language file.

### Editor
- **Overlay**: a see-through picture to build after with your own polygons. It lies over the map or behind its ground, F2 hides it, and locked it never gets in
  the way of a click. Unlocked it can be moved, turned and stretched, and corners you draw jump to the lines on it. It stays with its map: it is there again when
  you open the saved map (the 50 newest are kept), and it never goes into the .pms.
- **Use as an overlay** under every drawing of the Map AI: a new empty map with the sky and texture of the drawing, and the drawing half see-through over it.
  Its starts, flags and kits can stand on the map from the beginning. It can also lie over the map that is open.
- **Your own drawing as an overlay**: choose a file, paste it with Ctrl+V or drop it on the editor. The paper is taken away, also coloured paper and a photo with a
  shadow across the sheet; a frame cuts the sheet out of a photo that shows the table as well. The drawing can be turned and given one colour that is seen on every map.
- **Smooth the floors**: the checks show where a soldier gets stuck in the game when he runs or lands, and one click lays the ground there anew, for the whole
  map or the selected polygons. Shape, colours and textures stay the same.
- Image to polygons can take the paper out of a picture first, and large pictures no longer lose their thin lines.

### Map AI
- A soldier no longer gets stuck all the time on new maps: the ground is made of large polygons that carry him, and the fine shading lies over them as polygons
  nothing collides with. In our simulation landings from a jump that stop him fell from one in two to one in six; on highly rated maps it is one in nine.
  Drawings kept from before get the same when you open them again.
- **It learns from what you correct**: the program keeps every drawing beside the map you made of it. From 40 corrected drawings on the training page offers a
  lesson from them, about 20 minutes on the card after reading the maps, which stays only when it helps on corrections it has not seen and other maps come out no
  worse. A drawing whose ground you changed by more than a tenth counts as a map of yours as well, as much as one with four stars.
- "Smooth the floors" and a part you had drawn again do not count as your corrections. A project file remembers the drawing it was made from.
- **Draw a part again** leaves no dark splinters at the border of the part any more.

### Library and ratings
- Filter by **My stars** (given or not) and **My category** (chosen or not), in any combination, for example maps with stars but no category. The number of maps
  stands beside each choice.
- Excluded maps are a choice of their own and no longer stand among the maps without stars or without a category.
- Saved views and remembered filters of earlier versions open with the new filters.

### Languages
- Every text of the program stands in a language file under a short key: `languages/en.json` in English, `languages/pl.json` in Polish. Under **Settings →
  Language** the key, the English and your words stand side by side.
- **Save the English texts as a pattern** gives a file with the English beside an empty place for your words, to be filled in with any text editor and loaded
  again. What you leave empty is shown in English.
- Translations and corrections you made with earlier versions are taken over by themselves; the file as it was stays beside the new one.
- A language can bring its own words for the filters of the map search and names for the folders of screenshots and packs. A search saved in one language works
  in every other.
- Alt+Shift and a click correct an English text too.

### Smaller things
- Where polygon types are coloured, shading that lies over solid ground keeps the picture free: the ground under it shows its type, and the legend counts the
  shading on a line of its own.
- On Linux with Node 26 a training or the program itself could stay open for ever after its work was done. Now it ends.

## 2.27.0 — 2026-12-25

Two helpers of the Map AI in the editor, a gallery that draws over night, and many shorter ways through a large library. The first start looks once through the maps you deleted, in the background.

### Map AI
- **Gallery: many AI maps** in the New map window: order up to 200 maps and leave the computer. They are drawn one after another, also after a
  restart, and make way for a training. Look them through as a sheet of pictures with stars, bin, large view, save to the library and **More like
  this**; a table shows which modes, layout maps and settings came out best.
- Every new map for Capture the Flag, Counter-Strike, Infiltration and Trenchwars is walked through by a simulated soldier: the window says whether
  all flags can be reached and marks the place where not. The gallery can show only the good ones.
- AI maps, except climbs, come with simple paths for bots, so that bots move when you try a map alone.
- After a training the installed model and the new one draw the same maps side by side, and you choose which one stays. The other one is kept and
  can be put back.
- The training page says whether a longer training, more maps or a larger network would help, with the scores of every game mode. A single mode can
  get about 20 minutes of extra lessons, which are kept only when they test better on maps the network never learned from.
- Maps that come out much darker than the ones you rated highly get lighter colours, so that a dark texture no longer makes a nearly black map.
- No training learns from AI maps you saved to the library until you change their ground yourself.
- Scenery on large pictures no longer brings an invisible bullet stopper as wide as a house. A training no longer crashes now and then right after it
  has read the maps.

### Editor
- **Decorate the map** in the Scenery assistant: the Map AI proposes scenery, colliders and kits for your terrain. Untick a picture or click single
  things away, and take the rest in one step. It does well on natural ground and little on Counter-Strike maps and climbs.
- **Draw a part again**: put a frame or a freehand outline around a part of the map, and the Map AI draws three proposals that go on from the ground
  around it. Nothing changes until you take one.
- **Edit both halves** of a symmetric map at once: terrain, colours, textures, scenery, starts, flags, kits, colliders and bot paths appear mirrored on
  the other half, with the teams swapped, and one Ctrl+Z takes back both. The axis can be upright, level or a turn by 180°.
- **Groups with a name**: Ctrl+G makes one thing of a tree with its bushes or of a whole base, to move, hide and lock together. A double click goes
  inside, Esc comes out, Ctrl+Shift+G takes it apart. Groups live in the project file.
- **Lay paths for bots** makes a rough start on any map, to be improved by hand.
- The checks say when nothing on a map is solid in the game, and saving repairs it.
- Putting an earlier save back can no longer lose that save, and what you had not saved waits under **Discarded maps**. Earlier saves stay with their own
  map when a copy takes its name.
- Pasting, prefabs and the scenery stamp no longer list a picture twice when only the letter case of its name differs. Pictures with ragged edges
  become polygons in a fraction of a second.

### Ratings
- **Rate right in the library**: 1–5, 0 and X judge the open map on any list, and the stars of a row take a click. Backspace takes back step after step,
  up to 1,000 of them.
- **Sheet of pictures** in the ratings window: about 24 maps at once, to be rated, excluded or thrown out with a key or a click. Space shows one large.
- **To look through**: lists that are always up to date, with CTF maps that look like climbs, maps with the same ground, copies of maps you excluded and
  the maps where the AI was wrong.
- **Saved views** keep filters, order and search under a name.

### Library
- **Bin**: every map you deleted, with picture, date, stars and category, can be found by name and put back. Nothing goes for good without your click. Del in
  the ratings preview means junk: the map is excluded and lies in the bin, and one undo brings it back. Deleting can also work without a question.
- **Near copies** are sorted by what differs: only the scenery pictures, only the name, the way they play, or one of them rated. The easy ones are settled with one
  button and one undo. In the comparison, V held down swaps the two maps, so that differences blink, and C goes to the next change.
- **Add maps**: drop a ZIP, RAR or 7z on the window and see only the maps you do not have. Nothing in the game folder is replaced, and a pack can be taken back for
  30 days.
- Maps and sceneries copied into the game folder or your map folders show up by themselves. Settings has a switch for it.
- **Faults in maps** under Clean-up finds walls players walk through, holes inside thick walls, dead bot links and lost scenery. A repair writes a copy and
  shows it beside your map, which is replaced only when you say so.
- A pack of everything the filters show is one click beside the number of results. Every scenery picture says how many maps use it and leads to them.
- A map renamed outside the program finds its stars, category and tags again.

### Smaller things
- The program opens at once also after the computer was switched on, and reads the map folders meanwhile.
- **Make ready for a server** and the repairs of the Workshop give a map ground that players do not fall through, when it had none.
- The English interface uses the words of a map maker instead of those of a programmer, and every thing has the same name in all windows.

## 2.26.0 — 2026-12-25

Everything since 2.8.4; the versions between were never published.

### Before you update
- Unpack or pull the new version over the old folder: `data/` and `exports/` stay as they are ([updating](README.md#updating)).
  The first start reads every map once more, about 15 seconds for 13,500 maps.
- The earlier map generators are gone: Map from examples, Courses and arenas, Climb tunnel and Timed climb in the New map
  window, the starter templates, the route time planner and the comparison with player runs. The Tunnel tool of the editor stays. In their place
  comes the **Map AI**, which draws only after a training on your own maps.
- `soldat_map_dots.py`, the SMA index and the additional artwork libraries of the clean archive are gone.
- The program opens without a password. Only the page for the AI training asks for the login you made.

### Map AI
- **New map → AI map** draws a whole map for a game mode: terrain with its polygon types, colours, texture, sky, weather, starts,
  flags, kits, colliders and scenery. It has learned from your own library, on your own computer: [MAP-AI.md](MAP-AI.md).
- The layout follows a map you rated highly, any map of your choice, or nothing. Size, scenery, symmetry, polygon detail and
  the seed can be chosen; the same seed with the same settings draws the same map again.
- The last 20 drawings stay, also after the program is closed. Any of them gets another number of polygons in about a second, down to a few hundred **For editing
  by hand**, and **More like this** draws new maps on its plan and in its style.
- A training is started, watched, cancelled, finished later or thrown away under **Settings → AI training**. A new model is measured against the installed
  one on maps neither has learned from, and a worse one is installed only when you say so. **Train further** adds to what the model knows,
  **Completely from scratch** forgets excluded maps.
- Signatures, logos, adverts, nudity and gore stay out of new maps, and so does every picture you mark **Never use this picture in generated maps**, where you see it.

### Ratings and categories
- **Rate and sort** above the map list: a category, half to five stars, or "excluded" for every map, with a full-screen preview, keys, queues,
  lists of names and 32 steps of undo. A recogniser learns from your word and suggests the rest; the **AI** tab groups the library by it.
- Your stars stand in every row, and above them what the AI thinks, also for maps you have rated. An arrow shows how it changes its mind while you rate.
- Stars, category and exclusion follow a map that is edited, renamed, moved, deleted or brought back.
- Ratings, categories, tags, corrections and settings are copied by themselves on every day you work, also to a second folder on another disk.
  **Settings → Copies of your work** puts a copy back.

### Copies, comparison and clean-up
- **Clean-up → Near copies** finds the same map under another name by its content. Compare two maps side by side or with a slider,
  keep one with ← or →, or keep both for good with **B**. The one that stays takes over stars and category it lacks, and the normal name
  instead of a random ending when you like.
- **Compare** does the same for 2 to 30 ticked maps, the older on the left. **Show changes** marks on both maps what differs, polygons, scenery, objects and bots
  apart, and it is said which map has the newer scenery pictures and whether the two play differently.
- **Deleted maps** (Clean-up → More) lists what was moved to the backups: the maps that had something their copy does not have come first, one key
  puts a map back in the place of its copy. **Names with a random ending** gives maps the names they had before a clean archive cut them.
- **Undo** at the bottom of the page takes back the last deletion or renaming, with ratings, tags and names.
- Clean archive leaves clean maps alone, leaves out the maps you deleted or excluded, says how much room it needs and can be stopped.

### Map library and view
- The top bar holds the program itself; what can be done with ticked maps stands above the list. Every active filter stands there too, with a cross.
- The search lists maps with the word in their name first, the list can be sorted in both directions, and it keeps its place after the editor and after a restart.
- **Map management** (Settings, off at first): rename a map with F2, delete it with Del.
- Details of a map: stars, category, exclusion, and the copies of this map with their ratings.
- Rain, snow and sandstorms, moving GIF scenery with the timing of Soldat 1.7.1, an outline of the ground in the colours of the polygon types, and flags that
  stand on one spot drawn apart. All of it can be switched off.

### Map editor
- Dragging is smooth on maps with thousands of polygons, picks what you clicked, lands on the grid, and Escape puts everything back.
- Tidier: three buttons for the tools, short bars, one switch for each layer, and a locked layer that is really locked. The right button opens a list
  at the pointer with what can be done there.
- Scenery is found by what it shows ("wooden bridge", "crate"), in the language of the interface, and **Repair everything safe** cleans a map in one step.
- **Where a soldier can get to** (View) colours the places each team reaches by running, jumping and with its jets, and says which flag is out of reach.
- The brush also gives polygons a type, ground that is moved catches with any of its corners, and a click on the empty part of a picture takes what lies behind it.
- The last ten saves of a map can be looked at and brought back.
- **Symmetry → Make symmetric** and **Mirrored decorating** keep both halves of a map alike.
- The tunnel tool is simpler: draw a route or take an automatic one, choose difficulty, colours and width, watch the soldier, insert. **Finish tunnel** turns it
  into ordinary polygons.
- The soldier of the playtest and of the tunnels jumps, runs and flies as measured on servers.
- Saving names the map it would replace, always keeps a backup, refuses what the game could not load, and never writes over a file another tab has changed.
- Large pictures are traced in full detail (Image → Polygons), a project is saved again without a question, and recovery drafts remember what they came from.

### Workshop, packs and screenshots
- The Workshop opens on what a map needs, shows its progress over many maps and can be stopped. The size repair no longer offers to enlarge good sceneries.
- Merging a map again never changes another map that uses the earlier layers. **Missing scenery (_m)** writes copies without the entries nobody can load.
- A new pack never replaces an earlier one, and the preview of large packs no longer freezes the program. Downloaded packs are opened in Settings, next to the map sources.
- **Make ready for a server** repairs copies of the ticked maps, checks them and packs them with their pictures in one go, with one report.
- Pictures of maps can be copied and pasted elsewhere, are 1920 px or 4K wide when you like, and can have a transparent background. Many maps fit on one sheet, and
  a short film shows moving scenery and weather. A large batch says beforehand how much room it takes.

### Starting, languages and safety
- For Windows there is a download that needs nothing else installed.
- Starting the program twice opens the running one, new libraries and the interface are put in place by themselves after an update, and a restart finishes files that are being written.
- **Settings → Problems** says what is wrong now and what works on this computer, and restarts the program. **Ctrl+K** finds every command and any map by its name.
- Languages are files: `languages/pl.json` holds the Polish words, read anew from the first to the last. Under **Settings → AI training** you add a language of your
  own, and **Alt+Shift** with a click corrects a text where it stands.
- Another website open in the same browser could read from the program (the check of foreign sites did not know `/API/`); that is closed. Folders with
  textures and scenery serve pictures only, no page of the program can be shown inside another site, and a link to another computer is refused before Windows signs in there.
- Settings, drafts and maps are on the disk completely before they replace the old file. Deleting stops when a backup cannot be written.
- What fails is said in plain words, and an error in one panel no longer empties the page.

### For developers
- `npm run test:py` runs the Python tests, `scripts/ai/mapgen/rehearsal.ts` a whole small training. `node scripts/texts.mjs` keeps the texts of the languages,
  `node scripts/portable.mjs` makes the download for Windows.
- More than 1,500 tests, and a check on Windows and Linux for every push.

## 2.8.4 — 2026-11-25

### Wall protection
- Deadly strips go only into walls that stop both players and bullets. Walls of type 2 (Only Players Collide) are
  left out, because a strip inside them would start stopping the shots and grenades that fly through.
- One-way walls and boosters (all collision normals pointing the same way) get no strips, so players can still cross
  them in their direction; the clearance is measured from their edges.

### Map editor
- Opening the Climb tunnel tool no longer marks an untouched map as changed. The automatic jump profile from the
  library used to add an undo step and switch Ctrl+S to the project save, and undo could loop on a sketch without a
  profile.
- An unapplied tunnel section edit is discarded when you leave the tool, so undo and redo in other tools act on the
  map.
- Every tunnel setting is its own undo step, while moving one slider still merges into one. Undoing the insert of
  another tunnel shows its sketch again.
- Pressing again on the selected object drags that object; the object below is picked only by a click without moving.
- Fields for several selected objects show "—" when their values differ, and a typed value applies to all of them.
  Waypoint flags show a mixed state.
- The Outliner list is built only while its tab is open, so drags on large maps are faster.
- The map check reports one-way walls as a hint and no longer offers a fix that turned them into solid walls.
- The map check reports scenery file names longer than 50 characters or with characters the map format cannot store.

### Library, packs and screenshots
- Checking and extracting downloaded ZIP packs reads the archive in place and inflates files in the background:
  large packs no longer freeze the app, and archives over 2 GB work.
- Search words such as `is:constructor` are treated as text instead of matching internal names.
- Maps with more than 5,000 bot waypoints are marked as maps the game won't load, and the editor refuses to save them.
- The pack builder clears a preview error after a successful preview and no longer shows a stale preview.
- A tiled 100% screenshot draws the name label on every tile it covers.
- The map comparison view recovers after a graphics card reset.
- The previous `_o` preview keeps its tiles while a new one is baked.
- Clean archive: a resumed export of a plan made by an older version keeps the short map names option.

### CTF reachability tool (`soldat_map_dots.py`)
- Walls of types 20 and 22 block the dots, and each team's own walls (Alpha Players, Bravo Players) block only that
  team.
- The image height is capped at 8,192 px, so very tall maps no longer need gigabytes of memory.

### Tests
- 359 automated tests (1 new).

## 2.8.3 — 2026-11-24

### Map editor
- A move, rotate, scale, brush or UV drag stays one undo step however long you pause during it. Placing a collider
  and dragging its size is one step, and Re-roll replaces the previous roll.
- Space pans the map again after you click a toolbar button (since 2.8.0 it pressed the button again). Buttons reached
  with Tab still react to Space.
- Saves run one at a time: Save as during a quick save no longer points the document back to the old file, and
  Ctrl+S during a save shows a message.
- Deleting a recovery draft or a prefab asks for confirmation, and prefab save and delete errors are shown.
- Enter in the New map dialog no longer discards unsaved changes; only the "Discard changes and create" button does.
- Undo, paste, duplicate, delete and arrow nudges are ignored during a drag (their result used to vanish or come back).
- Align no longer pushes spawns, colliders and waypoints a few units further on every click.
- Picking a header value that is already set (the texture in use, the same jet amount) no longer adds an undo step,
  and other header edits keep the in-game jet value stored in the file.
- Poly Fixer no longer moves the camera and resets the selection after every edit while its tab is open.
- The History panel and the new messages are translated in the Polish interface.

### Library, viewport and workshop
- A screenshot taken in the editor uses the editor's map for the file name and size, not the map selected in the
  browser.
- The workshop's overwrite confirmation is cleared when you change an option that picks the output file (archive
  mode, name length, destination).
- ↑/↓ in the object inspector no longer also switches the map in the list.
- The loading overlay stays until the new map is on the GPU, so the previous map is no longer shown under the new name.
- Edit map opens the selected map, not the previous one, while the new file is still loading.
- Batch optimization counts errors in a row correctly when maps are skipped in between.
- Asset thumbnails in the map details come from the map's own package.
- Missing Polish texts in the library, the prefix manager and the workshop.

### Server
- Duplicate checks keep file digests between scans (by path, size and modification time), so saving or fixing a map
  no longer re-reads every duplicate candidate.
- A clean archive export still works after the app folder was moved or renamed.

### Tests
- 358 automated tests (1 new).

## 2.8.2 — 2026-11-24

### Built-in prefixes
- **Custom Prefixes** is now **Manage prefixes**, with a new **Built-in prefixes** section: pick a default group, move
  any of its prefixes to another group or turn it off, and restore one group or all of them.
- The changes apply at once to the sidebar, search and the next start. The JSON export of the rules includes them,
  and older rule files still import.
- Maps without a prefix are labelled "(no prefix)"; when that assignment is turned off, they move to Other.

### Fixed
- Saving or deleting a prefab could wipe the whole prefab library when its file was locked for a moment or damaged.
  Now the save stops with an error, and a damaged file is kept aside as a `.broken` copy.
- A recovered editor draft of a project keeps its link to the package graphics (the autosave dropped it).
- Clean archive:
  - storage left by a job that was interrupted by closing the app (a copy of every map and asset, often several GB,
    and half-written export folders) is freed on the next start;
  - a failed write of the job state (full disk, a file held by a scanner) no longer stops the server;
  - artwork libraries with multi-part RAR sets named `.part01.rar` are read instead of skipped;
  - damaged archive dates far in the future no longer win the choice of map version or break the export;
  - a texture whose edge could not be converted goes to `review/unreferenced/` instead of the playable `textures/`.
- Similar maps: the chosen maps always get their scenery images compared, even in very large libraries.
- Server map packs: the map list and the README name each packed map once when two selected maps share a file name.
- A failed write of the map cache (full disk, locked file) no longer stops the library scan.
- Setting up the local administrator works on drives without hard links (FAT32, exFAT).
- Errors from saving prefix rules are translated in the Polish interface.

### Security
- Requests that other websites trigger through images, scripts or links (marked cross-site by the browser) are
  rejected on `/api`.
- A BMP file that claims a huge image is rejected instead of allocating gigabytes of memory.
- Unexpected server errors return a short JSON message instead of an HTML page with the stack trace.

### Tests
- 357 automated tests (4 new).

## 2.8.1 — 2026-11-24

### Documentation and texts in English
- `CHANGELOG.md` is now in English, for every version.
- The clean archive guide is in English and is now called `CLEAN-ARCHIVE.md`.
- `LICENSE` contains only the English text; the terms have not changed.
- Server and browser console messages, code comments and the `package.json` description are in English.

### Clean archive
- The CSV reports (recovery decisions, missing artwork decisions, map versions and dates) and the legend in
  `missing/<map>.txt` are written in English, like `review.csv`.
- `report/wersje-map.csv` is now `report/map-versions.csv`. Clean copies exported by 2.8.0 still offer their
  versions report for download.

## 2.8.0 — 2026-11-24

### Map generators and climb tools (new)
- **New map → Map from examples:** a separate, editable map built from one to eight local PMS maps (the map selected
  in the library, maps added by name or tag, or a sample of the filtered results).
  - **Compose a new layout** matches openings, joins sections and carries over scenery and material colours;
  - **Reshape the first map** changes the silhouette of the first map but keeps its waypoint links;
  - sky, terrain texture and palette can each come from a different reference.
- **New map → Courses and arenas:** a platform time trial (Relaxed, Time trial or Expert, with a jump profile measured
  on your local climb maps), CTF, Trenchwars and a symmetric arena. The preview draws a simulated run from the Alpha
  spawn to the Bravo flag, timed at 60 ticks per second.
- **New map → Climb tunnel:**
  - your own route from the start to the flag, a ready shape (**Spiral**, **Rolling hills**, tested courses) or
    **Automatic route** built from direction, length, difficulty and seed;
  - width, rock palette, surface mix, obstacles and **cave chambers** (alcoves, galleries, shafts, ice, rest areas)
    change in a live preview;
  - **Pilot run** simulates a soldier and shows the path, the time or the place where the soldier stopped.
- **New map → Timed climb:** a course for a target time such as 1:00. Map Studio tests section variants and reports
  the time of a continuous run from the Alpha spawn to the Bravo flag.
- **Tunnel tool (T)** draws a tunnel directly on the map:
  - for each section: move the bend, change the landing height, bounce and local width, check the section or the
    whole route, and rebuild it;
  - **Compare variants** puts two to four variants side by side between the same gates;
  - **All splits** shows the section times of one continuous run, and **Route time planner** moves the route
    towards a target time;
  - every change is one undo step.
- **Library style and comparison:** gaps, rise, landing width, rebound, exposed edges and jet fuel of your favourite
  maps, a tag or a source, compared by median and outer percentiles.
- **Climb movement library:** five small practice maps with measured approach, speed and landing ranges. After a
  stalled run, **Test targeted repairs from start** measures alternative local fixes on the whole route.
- **Compare with player runs:** record your own runs (game version, time, finish or stop, split times) for exactly
  this route. JSON export and import move them between browsers.
- **Laser Draw → Stroke mode → Platform route** turns a drawn line into a route with jumps, deadly pits, hurt zones
  and bounce pads, in the proportions of your climb profile.
- The simulation is an estimate for the generated route on the way to the flag. Hand-edited routes, flag returns and
  race times still need a playtest in the game.

### Map editor
- **Shapes (B):** box, free outline, ramp and spike. Drag from the base to the tip or between two corners; the
  direction follows the gesture or is picked from a list.
- **Poly Fixer** finds point contacts in normal terrain (corner on edge, corner to corner), shows each one on the map
  with a close-up and overlaps the tip into the neighbouring triangle by up to 2 map units. Repair one contact or all
  of them, with undo (Ctrl+Z). The map check also reports gaps narrower than the soldier.
- **`.smaproj` projects** keep the map together with the drawn route, the generator settings and the jump profile;
  **Export .pms** writes the playable map. Recovery drafts store the same data.
- **Custom tool keys** (F1 or ?): picking a letter that is already taken swaps the keys of both tools, and one button
  restores the defaults. **F4** hides and shows the side panels.
- **Remove unused scenery entries** tidies the scenery table of the map (with undo).
- **Copy Style to Scenery Stamp**, and Backspace removes the last drawing point.
- Optional Font Awesome Solid icons on the tool rail (the icon pack is installed in local administration); the Lucide
  icons stay the default.
- An operation that would exceed the 5000 polygon limit is blocked with a message.
- Saving can limit the length of the file name (see below).

### Map workshop
- **Wall protection:** transparent Deadly strips inside thick walls (by default 1 unit wide, with 2 units of
  clearance from the surface players can reach):
  - for the whole map, only the painted area, or along a strip you draw (Shift + drag gives a straight strip);
  - the pink brush excludes an area, green brings it back, and where strokes overlap the last one wins;
  - the preview shows the textured map and the polygon count (limit 5000), and the result goes to a separate PMS in
    `exports/guarded-maps/`, also for a whole list of maps;
  - optionally restores missing collision sectors inside walls along a manual strip.
- **File name length limit** before `.pms`: 16 characters (compatibility with older server tools), 24 or 32, with a
  **Suggest a short filename** button. It works in the workshop and when saving in the editor.
- Safer `_o` and `_a` saving: Map Studio waits until every layer is uploaded, checks their number against the
  preview, never overwrites a graphic that belongs to another map or was changed by hand, and reports scenery it
  cannot read.

### Library, clean-up and packs
- **Similar maps:** compare selected maps by terrain silhouette and scenery images. It finds work-in-progress
  versions, renamed copies and near duplicates, also against the rest of the library.
- **Verified duplicates** instead of CRC32 alone: a copy must have matching map and artwork content.
- New search filters: `is:draft` (a draft marker in the map name, such as wip, beta or test) and `is:draft-scenery`
  (scenery with a draft name).
- **Clean archive** (Clean-up → Clean archive, also from the map workshop):
  - a verified, portable copy of a whole collection, for example the SMA archive together with the maps installed in
    the game;
  - assets are resolved in their original packages and deduplicated by SHA-256, and PMS references are rewritten;
  - maps with missing files get a `missing/<map>.txt` report; CSV reports cover maps requiring review, map versions
    and dates, and missing artwork decisions;
  - the result goes to `exports/clean-archives/`, and the guide is in `CLEAN-ARCHIVE.md`.
- **Server map packs:**
  - **Remove unused scenery entries from packed maps** cleans the scenery table in the packed PMS copy and skips
    unused graphics;
  - maps with missing files can go into the pack with a list of what is missing in `missing/<map>.txt`;
  - before packing, Map Studio checks that the map has not changed on disk since the last scan.
- Extracting downloaded archives detects different files that would land under the same name, and restores the
  previous files after an error.

### Local administration and startup
- On the first start the browser opens the local administrator setup (a login and a password of at least
  12 characters). The panel is at `/admin` and in Settings, and Map Studio still runs only on this computer.
- `npm start` and the start scripts run the server under a supervisor:
  - **Restart Soldat Map Studio.bat** (Windows) and `restart.sh` (Linux) restart a running server, and the interface
    is rebuilt first when its sources changed;
  - `node scripts/restart.mjs --reset-admin` resets a forgotten administrator account and keeps a backup of the old
    account file.
- Download links for packs and map screenshots are signed with a local key.

### Under the hood
- New libraries `clipper-lib` and `earcut` (polygon operations and triangulation).
- Quality scripts `npm run quality:climb`, `quality:courses` and `quality:history`, plus editor frame timing in
  `scripts/editor-frames.html`.
- 353 automated tests.

## 2.7.0 — 2026-11-02

### Map editor (new)
- **Opening:** an "Edit map" button next to any map, or "New map" from a template (empty, arena, symmetric CTF,
  climb). Editing happens on the same WebGL preview as in the browser: textures, edges and scenery layers look as in
  the game.
- **Polygons:**
  - triangle, strip, fan, shape with automatic triangulation, rectangle and "laser" drawing;
  - vertex editing with welding of shared vertices and edge splitting;
  - all 26 types and bounciness;
  - vertex colours (brush, gradient, eyedropper), light baking, draw order;
  - textures: move, scale and rotate UVs, align to the world.
- **Sceneries:**
  - asset browser: each image once, with an HD badge and a count of its uses in the map, an "In this map" filter,
    "select all", "replace image" and recently placed sceneries;
  - dragging while placing draws the scenery at the chosen size;
  - Alt+wheel scales, Alt+Shift+wheel rotates;
  - size in percent with locked proportions, quick rotations, layers and order.
- **Scenery colorize:**
  - hue, saturation and brightness, a hex colour, 12 presets and recently used colours;
  - shifting the colours of many sceneries at once while keeping the differences between them;
  - a colour and opacity gradient across the selection;
  - random variation (size, angle, colour, opacity, flip) with re-roll;
  - depth haze for the whole map by layer.
- **Other objects:** spawns, flags and bonuses (all types), colliders, bot waypoints with connections and actions,
  and map settings (description, texture, background, jet fuel, grenade and medikit packs, weather, steps).
- **Selection and transforms:**
  - click (clicking again picks the object below), rectangle, lasso and a type filter;
  - select similar (Ctrl+Shift+A) and invert selection (Ctrl+I);
  - move, rotate and scale handles, exact X/Y/W/H fields, alignment;
  - snapping to the grid, vertices, edges and angles.
- **Tools:**
  - symmetry with team swap, prefabs, and copy/paste between maps;
  - image to polygons, an island and terrain shell generator, relief shading;
  - a soldier test with jetpack;
  - command palette (Ctrl+K), shortcut list (?), hiding the panels (Tab).
- **History and drafts:** unlimited undo with a history panel (one drag is one step). A draft is saved in the
  background and can be restored after a crash.
- **Live map check:**
  - engine limits, missing files, CTF rules, spawns inside walls;
  - polygons with collision normals pointing outwards, with a one-click fix;
  - hints (degenerate and duplicate triangles, narrow passages) shown separately and collapsed.
- **Saving:**
  - a new file `<map>_e` or any name: into the game folder, into `exports/edited_maps/` or into your own folder;
  - Ctrl+S saves again to the same place, Ctrl+Shift+S is "Save as";
  - overwriting needs confirmation and makes a backup.
- **File fidelity:** a map opened and saved without changes is identical byte for byte (checked on 3880 maps).
  Collision data (normals, sectors) is recalculated only for changed polygons, and a colour change alone does not
  touch it.

### Preview and performance
- GPU texture memory has a limit and frees the least recently used textures. Browsing hundreds of maps and `_o`
  previews no longer clogs the graphics card.
- "Refresh" reloads the textures, and files that failed to load are tried again.
- The editor loads only when it is first opened, so the app starts with a smaller bundle.

## 2.6.0 — 2026-11-02

### Map archive (`_a`)
- A new option in Optimize Sceneries: "Archive the map (`_a`)". Layers are merged as in `_o`, together with the
  default sceneries. Every scenery that stays a separate prop, and the polygon texture (with its edges from
  `textures/edges`), get a copy named after the map, e.g. `<map>_a_s1.png` and `<map>_a.bmp`. Another pack or a game
  update can no longer replace the files the map uses.
- The copies are byte for byte, so the format, the transparency colour and the HD / classic choice stay unchanged.
- Unused scenery entries are always removed, and missing files are reported in the result.
- With all three layers turned off you get an archive without baking: just the file copies.
- It also works in batch mode for a pack or the current filter, e.g. `tw_`: pick the quality (e.g. 4×) and the tiles
  (2048 px) and you get `*_a.pms` maps.
- A separate folder `exports/archived_maps/` (maps/, scenery-gfx/, textures/). A pack can then be built from the
  `*_a` maps in the Map Pack Builder.
- `_o` and `_a` results are not optimized again, because another bake only blurs them.

### Layer quality
- Auto mode picks 4× when the layers fit in the memory limit (previously at most 3×). The quality descriptions say
  that 4× keeps the most detail of HD sceneries.

### Map view
- **Pinning the player view:** with the tool on, a click leaves a frame on the map.
  - Each frame has a remove button, and the trash button removes them all.
  - Pinned frames and soldiers are remembered separately for each map.
- **"Soldier" tool:** a true-scale figure, about 14 × 24 units, with a skeleton from the OpenSoldat standing
  animation.
  - It also shows the rectangle the soldier uses to collide with polygons: 7 × 14.
  - It stands on the first ground below the cursor; with Shift it stays in the air. A click leaves it on the map.
  - With the player view on, the frame is centred on the soldier, like the camera in the game.
- **Click selection:**
  - Sceneries that are transparent at the clicked point go to the end of the list: empty parts of large images and
    barely visible fog and clouds (below about 16% opacity). A click selects what you actually see.
  - Clicking the same place again, or ↑/↓, picks the object below.
  - The All / Sceneries / Polygons filter decides what a click selects.
  - Polygons no longer drop out of the list when many sceneries lie at the clicked point.

## 2.5.2 — 2026-11-02

### `_o` preview
- When the zoom in the map window exceeds the resolution of the previewed layers (e.g. above about 230% at 2×
  quality), the preview bar explains that the layers are then only magnified and look softer than HD sceneries, and
  gives the game scale ("Game scale" button — 225% at 1080p). Example `tw_Doppleganger`: 83% of the props have HD
  textures (at least 3.5 pixels per world unit), so at 424% the original shows more detail than a 2× layer; at game
  scale the sharpness is 97.4% at 2× and 101.3% at 3×.
- The preview bar shows the quality the preview was built with (previously the one currently selected in the
  window).
- The description of 4096 px tiles says that they use more texture memory: they crop empty space worse, so Auto mode
  may pick a lower quality (`tw_Doppleganger`: 3× with 2048 px tiles, 2× with 4096 px tiles).

## 2.5.1 — 2026-11-02

### Fixed
- **The 1.7.1 fix (`_f`, "fix first, then merge") could break a map**, e.g. the water strips in `ctf_tw_hue` shrank
  into islands, because `water.png` was measured by the default 100×100 `water.bmp`. A size that is not a power of
  two comes from the file the author really used, and the game draws props by the size stored in the map — such
  differences are now shown with an explanation but not marked for repair. The classic 1.7.1 errors stay recommended:
  Power-of-Two sizes from the old MapMaker and HD enlargements from PolyWorks. A 1×1 file (a placeholder for a
  missing image) is never a repair target. Across the whole collection, 77 such cases dropped out of the
  recommendations.
- Optimizing a map that is already an `_o` result again (e.g. `ctf_tw_hue_o` → `ctf_tw_hue_o_f_o`) is blocked with
  an explanation — batch mode already skipped such maps.
- The "Compare" menu is no longer covered by the `_f` / `_o` preview bar.

### Tests
- 62 automated tests (1 new).

## 2.5.0 — 2026-11-01

Two interface languages.

### Languages
- The interface in English (default) and Polish. The choice is in **Settings → Language / Język**; it is remembered,
  and changing it reloads the app. The "Map sources" button in the header is now called "Settings".
- Server messages (errors, warnings, the content of files generated in packs, restore lists) arrive in the language
  chosen in the interface.
- Polish plural forms (1 mapa / 2 mapy / 5 map), and numbers and dates in the format of the chosen language.
- Texts in the code are written in English; the Polish translations live in the dictionaries `src/client/i18n/pl/`
  and `src/server/i18nPl.ts`.
- `README.md` in English, with a description of the extra tool `soldat_map_dots.py` (Python 3.10+, numpy, Pillow);
  the start scripts and `soldat_map_dots.py` print their messages in English.
- English names of the start scripts: `Start Soldat Map Studio.bat` (formerly `Uruchom Soldat Map Studio.bat`) and
  `start.sh`.

### Tests
- 61 automated tests.

## 2.4.0 — 2026-11-01

The first release with a README, a license and Linux support.

### `_o` sharpness
- Layers are slightly sharpened when they are baked, with a strength measured separately for each quality. The game
  filters the merged layer once more when it displays it (original sceneries only once), and that caused a slight
  softening. Sharpness relative to the original on `ctf_tw_hue` (1080p screen): 3× 96.7% → 99.7%,
  4× 95.9% → 99.7%, 2× 91.9% → 99.1%, 1× 79.1% → 97.1%; the average colour difference is the same or smaller.
  Existing `_o` files are worth regenerating.

### Linux and macOS
- The `start.sh` script checks Node.js, installs the libraries, builds the interface and opens the browser.
- Opening folders and the folder and file pickers also work on Linux (`xdg-open`, `zenity` or `kdialog`) and macOS.
  When the dialog program is missing, the app says what to install; the path can also be typed in.
- The game folder is detected from all Steam libraries (Windows; Linux, including Proton and Flatpak; macOS) instead
  of a path written into the code.

### Project
- `README.md` with instructions for Windows and Linux, `LICENSE` (any use; modified versions and projects that use
  parts of the code must credit TryHackX as a co-author), and the license, the author and the required Node version
  (22.13+) in `package.json`.

### Tests
- 59 automated tests (1 new), `npm audit`: 0 vulnerabilities.

## 2.3.2 — 2026-11-01

Scenery sharpness, Auto mode and letter case in file names.

### Fixed
- **Sceneries in Map Studio and in `_o` layers were softer than in the game** (report: the palms on `ctf_tw_hue`).
  OpenSoldat picks mipmaps half a level sharper (`r_mipmapbias` = −0.5), and the Map Studio renderer did not. Now the
  preview, the comparison, screenshots, the fidelity report and `_o` baking draw sceneries the way the game does.
  `_o` sharpness relative to the original on a 1080p screen: 3× 92.7% → 96.7%, 4× 93.2% → 95.9%. Existing `_o`
  files are worth regenerating.
- **Auto picked 1× (blurry in the game) for large maps**, because it computed the layer size from the rectangle
  around the whole scenery group. Now it counts only the tiles that contain something — the same ones Map Studio
  bakes. On the test collection (2370 maps to merge): 3× for 2031 maps (previously 1494), 1× for only 120
  (previously 454). `ctf_tw_hue`: 2× instead of 1×.
- Baking skips empty tiles; a layer that needs more than 500 tiles is rejected with a message (such a map would not
  load in the game anyway).
- The `_o` plan of a map with a prop at invalid coordinates (`ctf_LaaF-Run`, x = −9.2·10¹⁸) hung the server (out of
  memory). Such props are left untouched ("Outside the map").
- Categories in the sidebar: a plain click added an item to the selection instead of selecting it (e.g. the RSCS mode
  and the `tw_` prefix at once, which gave an empty list). Now a click selects only that item, Ctrl+click adds more,
  and selected items from different levels add up.
- The quality descriptions match the measurements: 3× is the sharpest at 1080p, 2× is slightly soft, 4× is for
  1440p and 4K.

### Letter case in file names (Linux)
- A pack built with "Fix letter case for Linux servers" contains a file under every spelling the maps use (e.g.
  `fx_P_cloud5.png` and `fx_p_cloud5.png`). Previously only the first one went in, so some maps on a Linux server
  did not find their scenery.
- "Clean-up" → "Letter case (Linux)": a report of files whose names differ in letter case from the entries in the
  maps, and renaming where all maps spell the file the same way (the list of changes for undoing them is in
  `data/backups/`). A "Fix…" shortcut next to the filter in the sidebar. Maps are not modified.

### Fidelity report
- A new "sharpness" measure. The average pixel difference barely reacts to blurred fine detail, so the report could
  show "Very high" even though the layers were clearly softer.

### Tests
- 58 automated tests (8 new).

## 2.3.1 — 2026-11-01

Closing the gaps left after 2.3.0.

### Security
- Dependencies without known vulnerabilities (`npm audit`: 0): `adm-zip` 0.6.1, `sharp` 0.35.5, `archiver` 8.0.0,
  `minimatch` 11 (through `overrides`).
- Safe extraction of map packs from the internet: the whole archive is validated before anything is written
  (zip-slip, links, encryption, unsupported compression, zip bombs), and it is extracted into a temporary folder.

### Fixed (code review of 2.3.0)
- After switching maps, the minimap was empty or showed the previous map.
- A resumed screenshot series starts from the right map and does not change the settings (previously it forced
  "skip existing").
- The star in a filtered list no longer reloads the map or clears the rows.
- "Clean-up": before a duplicate is moved, the disk is checked (the copy that stays must exist and be identical), the
  unused sceneries report works on the current index, and only one operation runs at a time.
- The `_f_o` name of long map names no longer loses `_f` and never repeats the source name; saving `_o` is rejected
  when the map changed after the plan was prepared.
- The CRC32 manifest matches the pack content, the server log is written immediately, damaged settings files are
  not overwritten, plus fixes in tags, search, the "Compare" menu and the error handling of dialogs.
- The renderer no longer deletes objects of a lost WebGL context (warnings after a graphics card reset).

### Tests
- 50 automated tests (18 new).

## 2.3.0 — 2026-11-01

The second round of improvements.

### Map workshop
- "Fix the 1.7.1 scenery sizes first, then merge": `_f` and `_o` in one click (result `<map>_f_o`), also in batch
  mode.
- "Now / after" thumbnails in the `_f` diagnosis table.
- The overwrite confirmation mentions the backup (previously it wrongly warned of a "permanent" deletion).

### Map preview
- Outlines of sceneries with 1.7.1 problems on the map (the "1.7.1 issues" button).
- A "Player view" frame (480 units high, with a choice of screen aspect ratio).
- A minimap with the view rectangle — a click moves the camera.
- Comparison of two versions of a map with a slider (original / `_f` / `_o` / change preview).

### Library
- Search with filters: `props>300 tex:ananas prefix:ctf_cs_ is:fav -is:dup tag:tournament`.
- Favorite maps and custom tags.
- "Clean-up": a CRC32 duplicate manager and an unused sceneries report — files are moved to a backup, never deleted.

### Packs and screenshots
- Presets for pack options.
- A manifest with the CRC32 checksums of the maps in the pack.
- Resuming an interrupted screenshot series.

### Engineering
- Local fonts (works offline, without Google Fonts).
- A server log in `data/logs/`.
- Dialogs load when they are first opened, so the startup bundle is smaller.
- 32 automated tests.

## 2.2.0 — 2026-11-01

A full code audit in two phases.

### Fixed — the most important
- **Blurry, paler sceneries in `_o`** (the icicles on `ctf_cs_office2`): layers were baked at 1 texel per world unit,
  while the game shows about 2.25 px per unit. A new default quality "Auto" (up to 3×), composition in RGBA16F and
  seamless joins between tiles. Existing old `_o` files are worth regenerating.
- Fixing a map whose name ends in `_f` could **overwrite the original**; `_f`/`_o` overwrote existing files without
  asking.
- Protection against websites that reach the local server (DNS rebinding).
- The cp1250 encoding of scenery names was incomplete — characters outside the Polish alphabet were lost on saving.
- The index scan could "hang" on small collections; new `_f`/`_o` maps did not appear in the list.
- The workshop could apply the `_f` fixes of the previous map to the newly selected one.
- Extracting a pack overwrote the server's `mapslist.txt` (now `mapslist_<pack>.txt`).
- An empty screenshot after a lost WebGL context, and silent errors in batch modes and when adding to a pack.

### New features
- A preview of the `_o` result in the map window before saving, plus a fidelity report at 1080p screen scale.
- Batch `_o` optimization for the basket or the filter.
- Backups of every overwritten file in `data/backups/`.
- An object inspector under the cursor (sceneries, polygons).
- Detection of maps that exceed the engine limits (500 props, 5000 polygons…) and of unreadable files — the "Won't
  load in game" category.
- Filters, view, layers, panels and the basket are remembered between runs; collapsible side panels.

### Performance
- A memory budget for decoded textures (384 MB), without needless copies in `<canvas>`.
- Faster hit testing under the cursor, fewer list renders, streamed reading of the SQLite cache.
- A cache of converted images on the server, asynchronous pack copying, and the `_f` scanner no longer blocks the
  server.

### Engineering
- `npm test` (22 tests) and `npm run typecheck`.
- The start script checks the Node version and rebuilds the interface by itself after an update.
- A single app version: 2.2.0.
