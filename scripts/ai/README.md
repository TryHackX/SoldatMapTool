# Local AI pipeline

Everything here runs on this computer. Training reads the Soldat folder and the extra map sources
from `data/config.json` and never writes to them. Models and caches live in `data/generator/`.

Requirements: Node 22.13 or newer. For training, Python 3.10 or newer with `torch`, `numpy` and
`Pillow`; the optional scenery recognition also needs `transformers`, `tokenizers` and
`safetensors`. The app itself works without Python, without CUDA and without any trained model.

## Map AI

The generator behind **New map → AI map**. Everything a player sees in a generated map is drawn by
three networks trained on the library: nothing is placed by a hand-written rule. The owner's
categories give the game mode, the owner's stars steer the style, excluded maps are never used.

```
npm run train:mapai -- cuda          # all stages, about ten and a half hours on an RTX 3080 Ti
npx tsx scripts/ai/train-mapgen.ts cuda [--fresh] [--clean] [--keep] [--force] [--continue] [--stop-after STAGE]
    [--autoencoder-minutes 60] [--flow-minutes 360] [--objects-minutes 180]
npx tsx scripts/ai/train-mapgen.ts cuda --clean   # a clean rebuild from today's library alone
npx tsx scripts/ai/train-mapgen.ts --resume       # go on with a training that was stopped or cut short
npx tsx scripts/ai/train-mapgen.ts --accept       # take a model that came out worse and waits
```

Every start is a new training on today's library, or goes on with one that was not finished. What a training
began with is in `run/library.json`: its maps with their stars, categories and split, the barred pictures and
its options. `--resume` (**Finish it** in the panel) goes on with exactly that, whatever changed since in the
library, the pictures, the device or the code: a stage keeps the digest it was begun with, so its checkpoint
stays valid. Two things are different. Maps the owner excluded since stay in the export, because the latents and
the checkpoints belong to its rows, but with weight 0 no trainer learns from them any more
(`mapgen/forget.ts`, `leaveOut`); what they taught before counts in `excludedLearned`. And a program that reads
maps in another way (`DATASET_VERSION`, `AUTOENCODER_VERSION`) refuses to go on. While an unfinished training
waits, another start ends with a message; `--fresh` or **Discard** throws it away.

`--clean` is the one way to rebuild the Map AI from today's library alone, for example after
excluding maps it learned from. It trains the autoencoder again whatever the installed one is,
measures the scale of the latents anew, takes the split of today's library, trains both other
networks from scratch and starts `lineage.json` anew, so no key of an excluded map is left in it.
In the panel it is **Completely from scratch**. It cannot be combined with `--continue`.
Without `--clean`, a full training (no `--continue`; under **More** in the panel) still keeps an
installed autoencoder that fits the library (below), and with it the scale of its latents, its
split and the keys it learned from; only the two other networks start from scratch. When maps the
installed model learned from are excluded now, the first lines of the log say whether the run
keeps anything they taught, and `model.json` counts them in `excludedLearned` (0 after a clean
training, unless they were excluded while it was interrupted or waited for your decision).

`--continue` (the **Train further** button) starts the map network and the objects network from the
installed ones (`--init` of the two trainers) at half the learning rate, by default for 150 and 60
minutes. What a network starts from stays its result unless a check on the held-out families finds
something better, so a run that trains on never makes the model worse by that measure. It needs
the installed autoencoder to be kept. When that has to be trained again, the run says so and is a
full training: both networks start from scratch and get the full times. The objects network
matches its pictures, textures and colours by name (`objects.train_on`), so it trains on after the
library changed, and what is new starts from fresh weights. An objects network of vocabulary
version 4 carried into version 5 starts with untrained fields (tint, collider, five support
classes), so there the weights it starts from never compete: its result is weights scored after an
update. A run with no update at all makes no model. `model.json` adds up the hours and
counts the runs in `continued`. A network that was to train on but could not load the installed
one is not published. When maps the networks learned from are excluded now, Train further says
how many in the log: only a clean training (`--clean`) forgets them.

| Stage | Code | Input → output |
|---|---|---|
| `export` | `mapgen/export-dataset.ts`, `src/shared/mapgen/datasetPlanes.ts` | library → `run/dataset/` (`maps.jsonl`, `rasters-N.bin`, `meta.json`), about four minutes on 8 threads |
| `autoencoder` | `mapgen/train_autoencoder.py`, `autoencoder.py`, `data.py` | random crops → `autoencoder.pt` |
| `encode` | `mapgen/latents.py` | every map and its mirror image → `run/latents/` |
| `flow` | `mapgen/train_flow.py`, `flow.py` | latent grids → `flow.pt` |
| `objects` | `mapgen/train_objects.py`, `objects.py` | latent grids and object lists → `objects.pt` |
| `publish` | `train-mapgen.ts` | backup, then `data/generator/mapgen/{autoencoder,flow,objects}.pt` and `model.json` |

Each stage stores a digest of its inputs in `data/generator/mapgen/run/run.json`, together with the
stage that was begun and how far it came (what the panel shows). The device is no part of a digest. Before the export the run measures the pictures: coverage and visible part of
every one, in `visual-cache/assets.json` and `images.bin`, which the scenery training shares. They are
read again only when a picture was added, changed or removed; other files in the folder do not
count. The export's digest includes these measurements and the code that measures props
(`propPose.ts`, `surface.ts`): new pictures make a new export and new latents, never a new
autoencoder. Right after the export a run that is to reach the objects network stops when there
are fewer than 256 training maps or 16 held-out maps, the least that network trains on. The three
trainers save a checkpoint every ten minutes at most (that of the map network is a gigabyte) and
continue from it with `--resume`. A trainer that
dies on its own (another program took the memory of the card, the graphics driver was reset) is
started again by the driver after 1, 5 and 15 minutes and goes on from its checkpoint; once it has
saved a newer one, its attempts count from the beginning. A trainer that raises `SystemExit` with a
reason (too few maps, a network that cannot be trained on) ends the run instead: another start would
end the same way. A crashed trainer ends
at once without unloading anything (`mapgen/exits.py`): after a failed CUDA call the usual way out
of the process can hang for good and keep the card.

What would end a run is looked for at its start. An unknown option, or one that contradicts `--resume`,
ends the driver before it touches anything. `mapgen/check.py` tries Python, PyTorch, NumPy and the
device before the scan, and with `--continue` whether both installed networks still have the size this
program trains. Before the export the free space of the disk is compared with 3 GB and 0.65 MB for each map.
The reason a run ended with is the exception or the last words of the Python script; the ones the panel
translates are in `src/shared/trainingReasons.ts`.

**Rehearsal.** `npx tsx scripts/ai/mapgen/rehearsal.ts cuda` runs all of this in about five minutes: the
real driver and trainers on 330 made-up maps in a temporary folder, with a cancel, a map excluded
meanwhile, a killed driver, the installation, a run that trains on and a drawing. Nothing in `data/` is
read or changed; only the training lock is taken. Run it after a change of the training code and before
a long training. It says what works step by step and ends with status 1 at the first thing that does not.

What the trainers share around a step is in `mapgen/steps.py`. A batch that does not fit the memory
is learned from in halves, quarters and so on, each weighted by its share. A batch that fits in no
size, or whose loss or gradient is no number, is left out and counted in the log; twenty in a row
end the trainer, so that the driver waits and starts it again. The batches of the two long networks
are made in a thread while the card works on the one before. A checkpoint that cannot be written (a
full disk) is only reported.

Trainers run by the clock: their budget, the learning rate and the checkpoints read
`mapgen/clock.py`, which counts only the time a trainer works. A gap that no step can take (the
process frozen by `scripts/pause-training.ps1`, the computer asleep) is not counted, and the time
limits of the driver only count while it is awake (`wakefulTimeout` in `pipeline.ts`).

The mode of a map is the owner's category, else what its file name and its markers suggest. Many
climb maps are called `ctf_` and have flags, so for a map without a category the mode recogniser
has a say as well: what it takes for Climb is learned from as Climb, or as `other` when it is
unsure (`modeReader` in `src/server/trainingModes.ts`, also used for the layout maps, the star
estimates and the scenery training). The log says how many maps that were.

Copies and versions of one map are a family (`groupFamilies` in `src/server/climbCollections.ts`):
the same name, the same file, or the same ground, which the map index keeps for every map as
`ground`. A family has the weight of one map; a copy without stars weighs as much as the rated copy
with its ground. Remixes, maps at least 80 % alike by the signatures of the near copies, keep a
weight each but are on one side of the split with their families (`kin` of a job).

Whole map families are held out of all three networks, and the two long ones keep the weights that
were best on them and stop when twelve (map network) or ten (objects) checks in a row bring nothing.
The library's own split sets a fifth of the families aside. The Map AI is tested on one in four of
those, about one map in twenty, and learns from the rest (`testOnFewer` in `mapgen/lineage.ts`):
that is plenty to see whether a network learns or only memorises, and a mode with 178 maps is then
learned from about 170 instead of 144. Which families stay held out is read off the content of
their first map (`staysHeldOut`), so it is the same in every run.

The log gives the held-out score of both long networks for every mode, with the number of maps
behind it, and the report in `model.json` keeps it (`perMode`). A mode with a handful of held-out
maps has a noisy number. The line `pairs of like maps` says whether a network memorises: up to 200
held-out maps beside as many it learned from, each pair of one mode and one size and scored in the
same way. The running loss `train` cannot be compared with `held out`: its times are concentrated
in the easy middle, its weights are not the averaged ones and most of its maps are larger.

**What a model remembers (`mapgen/lineage.json`, code in `mapgen/lineage.ts`).** The owner adds,
deletes and rates maps between trainings. Publishing therefore writes down which maps the
autoencoder learned from, which maps the two other networks learned from over all runs that trained
them on, which maps were held out, and the scale of the latents (mean and spread of every channel,
the latent of empty sky). The next training reads it:

* The installed autoencoder is kept while what it is has not changed (two version numbers:
  `DATASET_VERSION` for what the planes mean, `AUTOENCODER_VERSION` in `lineage.ts` for how they are
  coded and for its architecture; a test fails when one has to be raised, and neither the text of the
  code nor the training time counts) and most of the library is still what it learned from: it knows 0.64 of today's maps, held out or not (four fifths of
  the four fifths it learned from when it was trained), and four in five of its maps are still
  there (distinct maps, not copies). The split is left out of this on purpose: letting held-out
  maps be learned from changes what the other two networks see, not what the autoencoder knows.
  So after new ratings, or some maps more or less, only `encode`, `flow` and `objects` run again.
* While it is kept, the split stays that of the model. The library works out its split anew with
  every change, and a few families change sides each time. A family with a map that an installed
  network learned from stays a training family, and a family that was held out stays held out
  unless `testOnFewer` lets it go to the training maps for good, so no network is ever tested on
  what it learned from.
* While it is kept, `latents.py --stats` gives the latents the scale of the model instead of
  measuring it again over the changed library. A network that trains on reads its inputs as before.

**Better or worse than the installed one (`mapgen/compare.ts`).** Which maps are held out changes
with the library, so a number stored with a model says nothing about the next one. The trainers
therefore score the installed network themselves, on the maps of today that the new one is tested
on (`compared` in the reports). The map and the objects network are only compared while the
autoencoder is kept, because otherwise they read other latents; the objects network is judged on the
pictures, textures and colours that both networks know. With 10 % of the pictures renamed, the
installed one lost 2.5 % on those names alone, almost the whole margin. A new autoencoder is compared
right after its own hour, on one crop from each of up to 384 held-out maps of families the installed one
did not learn from; with fewer than 100 of them the log only says so.

A model is worse when the autoencoder's outline accuracy fell by more than 0.01 or its colour error
rose by more than 15 %, or when a network that started from scratch has a loss more than 5 % (map
network) or 3 % (objects network) above the installed one. (A network that trained on cannot come
out worse than what it started from.) To make that a fair race, an objects network from scratch gets
three hours, or as long as the installed one has learned over all its runs, six hours at most. A
worse model is not installed and not lost: the run stops, after the autoencoder or at the end, writes
`run/refused.json` and waits. **Install it anyway** in the panel, or `--accept`, installs it as it is
without looking at the library again. After the autoencoder it goes on with the training instead, and
that autoencoder is used although maps were added, excluded or renamed in the meantime
(`run/accepted.json`; `lineage.json` gets the maps it really learned from). **Discard** removes the
run folder. Until then no other training of the Map AI starts, except with `--fresh`.
`--force` installs a worse model without asking.

Publishing copies the installed set to `mapgen/backup-<time>/` (one backup is kept). The three files, `lineage.json` and `model.json` are replaced
together and the backup is put back if that fails (`mapgen/publish.ts`). `model.json` is written
last and lists the size and digest of every other file of the set; a folder without a readable one
is an interrupted install. Only a complete install is backed up, the backup
gets its final name only after it was checked, and older backups go only after the new set and its
`model.json` were written and checked, so a killed process, a cancel or a full disk at any line of
the publish leaves one complete set, and a power cut does as well, because the copies are flushed to
the disk before anything relies on them. The server puts the newest complete backup back when it starts
and finds an interrupted install, and so does the next training. When `model.json` is there but a file
is not the one it lists, somebody replaced that file or it is damaged: nothing is overwritten, and the
training ends with an error that names the file and what to do. What comes after (the label snapshot, removing
the work files) cannot turn a finished training into a failed one. The work files, several GB, are
removed after a publish unless `--keep` is given. The log is `data/logs/training-<date>.log`, and a failed run leaves one line for
the administration panel in `data/generator/failed-mapai.json`.

### What a map looks like to the networks

`rasteriseMap` draws a map at four world units per pixel on a frame aligned to 32 units, with two
empty cells of margin. Nine planes: `kind` (0, or `polyType + 1` of the last polygon that players,
bullets or flags can touch), `decor` (bits for the three visual types 3, 24 and 25), `cover`
(16-sample coverage of what can be touched, for outlines finer than a pixel), premultiplied
`red`, `green`, `blue`, `alpha` of all polygons in the game's draw order, and `du`, `dv`, the texture
displacement against the map's usual mapping. The exporter adds three planes of scenery coverage
(back, middle, front layer) and six planes of the texture field (below). Spawn points, flags and
kits become ten marker planes of blobs. Props, colliders and globals stay lists. Maps larger than
4 096 pixels on a side or 4.2 megapixels (2 % of the library) are left out.

**The texture field.** Six maps in ten bend their texture: along slopes, or around islands so that
a band of snow or grass in the picture follows the outline of the ground. `texturePlanes.ts`
measures this per pixel in a form that can be learned. Four slopes `ja`, `jb`, `jc`, `jd` say which
way the texture runs and how far it is stretched against the map's usual mapping (plain is 1, 0,
0, 1), and two phases `ua`, `va` say which part of the picture is shown. A phase wraps every repeat,
so it can only be learned where it changes slowly. That is the displacement (`du`, `dv`) on plain
ground and the picture phase where a mapper placed the picture on purpose. The networks therefore
learn both as unit vectors and answer with a short vector where a phase cannot be known.

* **Autoencoder** (`autoencoder.py`, 13 M parameters): 8 × 8 pixels become one latent cell of 16
  numbers, so a cell covers 32 × 32 world units. Kinds, visual polygons and invisible collision
  polygons are classified, coverage, colours, scenery coverage, markers and the texture field are
  regressed. The slopes are learned as a trend (the mean over the painted pixels in a window of
  nine by nine), the picture phase only on bent ground.
* **Map network** (`flow.py`): a conditional rectified-flow U-Net over 2 × 2 patches of latent cells
  with attention at the two coarse levels. It is told the mode (18 training categories), the
  owner's taste (none, disliked, neutral, liked) and whether the map is symmetric, each dropped at
  random for classifier-free guidance, and always the size of the map in cells. It is also told
  the style of the map, the mean and spread of every latent channel over the whole grid: one map
  has one palette and one density, and these 32 numbers carry them. For a new map the style is that
  of a library map of the mode, drawn at random (not of the emptiest tenth: the style of a map with
  hardly anything in it draws a nearly empty map). The style carries the palette only loosely, and
  drawings wander through more hues than library maps do. So the trainer also keeps the colours of
  every training map (`palette.py`: mean and covariance), and the worker brings a drawing to the
  palette of the map whose style it was given. That step only draws colours together and never
  spreads them apart. Maps of every size train together: a grid sits in
  the middle of a canvas from a ladder of sides (16 … 512 cells) and a mask tells the network where
  the map is. Batches are filled by canvas, by latent cells, so a batch of large maps is small. A
  mode with fewer than a thousand training maps is drawn more often, up to four times.
* **Objects network** (`objects.py`): a transformer decoder with cross-attention to the latent grid
  writes one sequence per map: the globals (texture, its scale along x and y and where its plain
  mapping starts, sky colours, weather, footsteps, jet fuel, kits, how much of the texture is bent,
  how much scenery), the spawn points (flags, the starts of Alpha, of Bravo and of everyone, kits
  and guns, each with its place), the palette of scenery
  pictures, then every prop with its slot in the palette, what it stands on, position, scale,
  rotation, layer, opacity and colour. Bullet colliders travel as props of a reserved picture.
  Pictures that only one training map uses are left out of the vocabulary. Spawn points are written
  since vocabulary version 3: a drawing only hints at them as faint blobs, while a sequence can
  hold on to "two flags, both teams, each on its side". A network of version 2 still loads and
  leaves the spawn points to the blobs. Since version 4 the position of a prop that stands or
  hangs is the place where it touches: the middle of the lower or upper edge of its picture
  (`anchor_offsets`, the transform of the map file). The corner a map file stores is a picture's
  height away from the floor, so the network of version 3 had to know every picture's height and
  guess a scale it had not written yet; after an hour of training 19 % of its standing props were
  within 28 units of a floor. In library maps 95 % of the standing props touch within 16 units of
  a floor line of the raster (hanging props: 87 %), so the place is easy to learn and can be asked
  for: `surfaces_of` in the worker marks the pixels within 16 units of a floor and of a ceiling,
  and a standing or hanging prop is written among those. `detokenise` gives the corner back
  (median 2 units off on library maps) and keeps the place as `anchor`; `assemble.ts` puts the
  foot of the picture there at its real size. Networks of versions 2 and 3 load and keep their
  meaning.

  **Vocabulary version 5** describes a prop as a mapper thinks of it. The owner's first drawings
  showed why: colliders lay anywhere (in the library 97 % lie on a prop), grass hung under ceilings
  the right way up, a tree hung from a ceiling. The exporter now measures every prop against the
  outline of the ground on the map's own raster, with the opaque part of its picture
  (`src/shared/mapgen/surface.ts`: signed distance, nearest outline point and which way it faces;
  `propPose.ts`: base, head and centre of the visible part and the direction it points; the opaque
  boxes come from the thumbnails of the picture catalogue and are stored with the vocabulary). A
  prop row is `slot, support, la, xc, xf, yc, yf, sx, sy, rot, tint, collider`:
  * `support` has eight classes: base on a floor (39 % of 139 541 library props), head on a ceiling
    (8.6 %), base on a wall (4.4 %), base on a ceiling (1.4 %), head on a wall (1.7 %), and free
    over ground (18 %), near ground (17 %) or in open air (8 %). An end is attached when it lies 14
    units inside to 10 outside the outline (more for long pictures: the peak in the library runs
    from 12 inside to 4 outside) and the picture points out of the surface to within 60 degrees.
    Flipped grass under a ceiling is "base on a ceiling" and an upright vine "head on a ceiling":
    version 4 called both "hangs" and left the flip to the scale tokens;
  * the place is that end, or the centre of the visible part for a free prop;
  * `rot` says how the picture is turned against its surface (0 = straight out of it, whatever the
    surface is) or against the world (0 = upright). Walls and ceilings always use the first, free
    props the second; on a floor the reading with the smaller turn is written, and on level ground,
    where both agree, the habit of the picture decides (follows the slope in at least 60 % of five
    or more clear cases, else upright, which is the more common pose: 11 446 against 4 903);
  * `sy` is the size alone and `sx` carries the mirror: a negative vertical scale is the same
    picture as the opposite rotation;
  * `tint` is a slot in the map's own list of at most sixteen colours, written after the palette of
    pictures: the sixteen most used colours of a library map cover 98.7 % of its props, and one
    black tree among green ones is then no longer a matter of one token;
  * `collider` puts a collider on the prop, at one of 5 × 5 places of its visible part with one of
    eight sizes. One collider per prop: 62 % of the library's colliders are taught this way (the
    others are the second and third collider of long walls).
  When a map is written, a class the picture never has in the library (under 3 % of 30 or more
  uses) is not offered, the place lies on the kind of outline the class names (`places_of`: floors,
  walls and ceilings told apart by the gradient of the blurred ground, widened by 16 units) or,
  for a free prop, where the map network drew scenery of that layer, and a picture that never
  carries a collider gets none. On 200 library maps written and read back, 89 % of 20 936 props
  come out again (7.5 % are pictures outside the vocabulary or the palette, 2 % the token budget),
  standing props 3.1 units from where they were at the median, which is the three units they are
  sunk. `train_on` starts a version 5 network from a version 4 one: the body and every row that
  kept its meaning carry over.

### Drawing a map

**Layout maps.** A map drawn from nothing has the look of its mode but seldom its plan, and more
hours of training bring little: in the last 20 000 steps the held-out loss of the map network fell by
0.005, to 0.435. It hardly memorises: on 47 pairs of a held-out map and one it learned from, of the
same mode and size, it had 0.582 and 0.551, with a standard error of 0.025. So by default a
drawing keeps the broad layout of a library map of the mode that the owner rated four stars or
more (`src/server/mapAiLayout.ts` picks one by the seed; three stars join in when fewer than five
have four, and with fewer than five of those too the variant is drawn from nothing; a rating
counts at once, with no training; the style option of the dialog does not change which maps may
give the layout; the mode of a map is read with the owner's tags, as in training; and a map whose
file no longer matches its entry in the library index, by size and checksum, is passed over for
another). `flow.sample` holds the average of the
drawing over blocks of 8, 4 or 2 latent cells (256, 128, 64 world units, the dialog's "loosely,
moderately, closely") to that of the straight path from its own noise to the layout map, for the
first 0.8 of the way (`LAYOUT_UNTIL`). It holds them approximately: the correction is averaged
over blocks and enlarged bilinearly, so it blends neighbouring blocks near their borders. Below
that scale every shape is the network's own, and
style, colours, texture and scenery come from elsewhere as before. The worker says in `layout`
which map it followed and the dialog shows it. "From nothing" is still offered, and "The whole map, changed a
little" (`like`) is the older, stronger tie to one chosen map.

The owner can also name the map (`plan` in the request): a library map he has not excluded, or a kept drawing, which is
assembled and rasterised like a library map. "More like this" is that with `style`: the worker then takes the style and the palette from
the followed map, and the server its texture, texture scale, sky, weather and steps, because the vertex colours were made for that texture. A
map to stay close to gives the same.

A drawing with a layout map starts from noise of 0.7 of the full spread (`LAYOUT_NOISE` in the
worker, `noise_scale` in `flow.sample`). From the full spread the map network draws ground in far
more pieces than mappers make and with rougher outlines, which is what the owner meant by a
template that does not look good. Four drawings per mode with the same seeds and layout maps,
against 100 to 120 library maps rated four stars and more (`measure-shapes.ts`; pieces of ground
and the length of the outline over the root of the ground's area, at the median):

| spread | 1.0 | 0.9 | 0.8 | 0.7 | 0.6 | 0.5 | rated maps |
| --- | --- | --- | --- | --- | --- | --- | --- |
| CTF pieces | 34 | 27 | 19 | 18 | 14 | 13 | 7 |
| CTF outline | 25.0 | 23.3 | 21.1 | 18.0 | 17.0 | 16.8 | 17.2 |
| RSCS pieces | 41 | 41 | 32 | 26 | 22 | 22 | 11 |
| RSCS outline | 18.5 | 17.1 | 14.4 | 13.1 | 12.4 | 12.1 | 16.3 |
| Trenchwars pieces | 71 | 48 | 34 | 29 | 23 | 17 | 13 |
| Trenchwars outline | 38.3 | 36.0 | 34.1 | 32.2 | 29.6 | 27.6 | 21.0 |

Climb drawings fall from 300 pieces to 53 (rated maps: 37). At 0.7 the outlines of Capture the
Flag drawings are those of rated maps, and below it platforms begin to go missing. A drawing
without a layout map keeps the full spread: at 0.7 it comes out as an empty ring or bowl (2 pieces
at the median, against 12), because nothing but the noise gives it an inside.

`mapgen/worker.py` is started by the server (`src/server/mapAi.ts`, routes under
`/api/editor/map-ai`) and kept for five idle minutes. It gives up the graphics card when a
training starts. For every variant it picks a size and a style like those of training maps of the
mode, integrates the flow from noise with Heun's method, decodes the planes, settles the polygon
types (`tidy`, below), brings the colours to
the palette of the map that gave the style (`palette.py`) and lets the objects network write the
lists, spawn points included (without that network, or when it writes none, they are read off the
marker peaks of the drawing). The network writes spawn points under three conditions that sampling
alone does not keep after a short training. `standing_room` marks where one can be: free air with
20 units of room above and a floor that neither kills nor hurts 10 to 46 units below a start and
6 to 30 below a flag or a kit; the numbers are those of 700 library maps (95 % of spawn points
have that room; starts stand 8 to 50 units above their floor from the 5th to the 80th percentile,
flags 6 to 34, kits 6 to 37). The floor is the first polygon below that stops the soldier, as
`doesPolyCollideSoldier` says: a polygon only bullets hit is none, a team's door is a floor for
that team's starts only, so a start over a bullet-only ledge above lava stands over lava. The
network chooses cell by cell
among such places. `habits` reads from `markers` in the map network's file what at least 97 % of
the mode's training maps have and what at most 3 % have: the first is written before the list moves
on, the second never (modes with fewer than 50 maps are left alone). `markerMost` in the same file
is the 95th percentile of how many spawn points of a kind a map of the mode has, and no more are
written: a network that is denied what it expected (team flags in a Deathmatch map) was seen to
write forty starts of one team. And a position stays inside
the frame of the map. With scenery "none" the list ends after the spawn points, so texture, sky and
spawn points are those the seed gives with scenery. Variant k of a request is exactly the map that seed + k draws alone.
A drawing whose terrain is within 0.035 of a training map of similar shape (mean difference of
24 × 48 pictures, mirror image included) is drawn again, twice at most, and so is a drawing with
hardly any ground in it; each new attempt takes its size and style from other library maps. The
distance goes back to the dialog, which says so when it is still that close. "More
like this" starts part of the way along the path from the latents of an example map and is never
drawn again for being close.

`tidy` in the worker settles what kind of polygon every pixel of a drawing is. Read pixel by
pixel a drawing is a patchwork of types, because a latent slightly off what the autoencoder knows
decodes to a type that is only a little more likely than the next. The decoder tells this apart
itself: it is at least 98 % sure of 94 to 99 % of the ground of a library map and of 72 to 95 % of
the ground of a drawing. So a pixel that is 90 % sure keeps its type, a type that is sure on less
than 15 % of its pixels is not in the map, and every other pixel takes the type the ground within
nine pixels speaks for. Where ground is and where air is stays as drawn. On held-out library maps
that went through the autoencoder this changes 0.1 to 1 % of the ground, on drawings 1 to 5 %, and
the number of type regions of a drawing falls to that of library maps (CTF: 32 to 13 per 10 000
ground pixels, library 15). The visual polygons lose their specks over five pixels.

`src/shared/mapgen/textureLayout.ts` turns the drawn texture field into texture coordinates. It
integrates the slopes into one deformed texture grid per connected piece of ground (a Poisson
problem, solved by conjugate gradients on a grid of 16 units) and ties the result to every phase
the network is sure of, so a band of the picture lands where the field put it. Slopes within 0.08
of plain count as exactly plain. The phases of a drawing are only roughly right, so the ties are
weak: for a texture of 128 units per repeat a certain phase counts a tenth of a step of slope
(`PULL`), and less for a larger texture, by the square of its size. On 20 drawings (eleven CTF,
five climb and four RSCS, all but three of the CTF ones after a layout map) and 12 rated library maps
passed through the autoencoder, at 2 800 polygons and without the three rules that follow:

| strength of a tie | plain ground of drawings bent by more than 0.15 | bent ground of drawings off by more than 0.5 | library picture off by a tenth of a repeat |
|---|---|---|---|
| 3 | 38 % | 34 % | 22 % |
| 1 | 33 % | 31 % | 24 % |
| 0.3 | 26 % | 26 % | 26 % |
| 0.1 | 21 % | 22 % | 29 % |
| 0.1, less for large textures | 15 % | 17 % | 31 % |
| 0.03 | 17 % | 18 % | 33 % |
| none | 15 % | 7 % | 48 % |

A mapper turns, scales and mirrors a texture, but hardly ever pulls it into stripes. Three rules keep
a drawing from doing so. (1) The slopes are learned as a mean over nine by nine pixels, and where the
texture turns or changes its hand that mean is short in one direction. `restore` keeps the turn and
the larger stretch (within 0.75 to 1.6 of the usual size), and gives a direction under 0.6 of the
larger stretch the larger one. (2) A seventh of the ground of drawings and of library maps is
mirrored along u. In a drawing mirrored and plain patches lie side by side in one piece of ground,
and between them the texture has no width at all: this was most of the smear. A piece therefore
takes the hand that most of it has. The other axis keeps its bands. (3) A tie is let go as it asks for
a change of slope of 0.5 (`ASKED`). On 24 drawings and 30 rated library maps passed through the
autoencoder, at 2 800 polygons, where smeared means pulled to more than twice the usual size or
squeezed to less than half of it:

| mean of all maps | without them | (1) and (2) | all three | all but (2) |
|---|---|---|---|---|
| ground of drawings smeared | 11.6 % | 3.0 % | 0.6 % | 8.8 % |
| plain ground of drawings bent by more than 0.15 | 15.7 % | 13.5 % | 7.4 % | 14.7 % |
| bent ground of drawings off by more than 0.5 | 12.1 % | 7.0 % | 3.0 % | 9.3 % |
| ground of library maps smeared | 5.0 % | 1.8 % | 0.7 % | 3.8 % |
| library picture off by a tenth of a repeat along v | 18.9 % | 19.1 % | 21.9 % | 21.9 % |

The worst drawing went from 72 % to 4 %. Of 48 rated library maps as their mappers made them, every
tenth has more than 13 %. The price is in the last row, and along u the picture of a library map
that is mirrored in part is no longer its own.

The shift goes to the vectoriser in repeats, whole ones included, so a turned or mirrored texture
costs hardly more polygons than a plain one. The bytes of `du` and `dv` are only for library maps.

`src/shared/mapgen/vectorise.ts` turns the planes into polygons: one planar map of all labelled
regions with shared simplified arcs (no cracks between kinds), outlines moved to the 50 % level of
`cover`, `earcut` and Delaunay flips, then Steiner points where vertex colours cannot follow the
colour planes or texture coordinates cannot follow the texture field, inside a polygon budget. An
error counts as far as the opacity lets it be seen, so faint haze gets no polygons. Where two
simplified outlines cross, only the crossing segments get their corners back, on the pixel grid
when nothing else helps.

The drawn line trembles by a unit or two where a mapper draws one straight side, so an outline may
leave it by 3 world units, three quarters of a pixel. Of all lines within that distance `contours.ts`
takes the one with the fewest corners, and a further corner only where it follows the outline clearly
better (`CORNER_WORTH`). Then every side moves onto the least squares line of the pixels it stands for
and every corner to where its two sides meet: the trembles cancel out, and a corner that is meant
stays one corner. An island or a hole that would lose or gain a tenth of its area gets a tighter
tolerance. `decide` in the worker smooths one more thing before all this, and before starts and
scenery are placed: parts of a drawing are neither ground nor air, with a `cover` near one half over
many pixels in the eight pixel pattern of the latents, and the 50 % line is a comb there. Library
maps have no such parts, not even after the autoencoder. Medians of 24 drawings (eleven CTF, five climb, four RSCS, two Trenchwars, two DM) and of
the 12 rated library maps of the table above at 2 800 polygons:

| | corner by corner, 1.5 units | fewest corners, 3 units | and undecided parts smoothed |
|---|---|---|---|
| corners per 100 units, drawings | 4.8 | 2.9 | 2.3 |
| polygons of a drawing | 2 280 | 1 460 | 1 390 |
| polygons under two units thick, drawings | 3.0 % | 2.3 % | 1.3 % |
| pixels that are ground in only one of drawing and map | 2.5 % | 2.3 % | 4.8 % |
| corners per 100 units, library maps | 1.8 | 1.5 | 1.5 |
| mean distance from the mapper's own outline | 0.52 | 0.50 | 0.50 |
| the same after the autoencoder | 0.75 | 0.72 | 0.72 |

The last step decides anew what is ground on 0 to 20 % of the ground of a drawing, 3.8 % at the median.
The starts of 22 drawings show why the worker does it before it places anything: done afterwards,
7 of 299 stood in ground that was new and had to be moved, done first, none of 286.

A map that does not fit is made coarser in this order: regions of fewer than 8 and 16 pixels join
the ground around them, then outline tolerance and speck size grow in turn up to 12 units and 64 pixels,
and at last whole regions are left out, the smallest first. A region that borders mostly on air is
an island and stays whatever its size (above three pixels). The report says which tolerance and
speck size were needed. The dialog's three levels of detail are 1 400, 2 800 and 4 400 polygons
(`MAP_AI_POLYGONS`). Of the 24 drawings 20 keep the first tolerance at 1 400 polygons, 22 at 2 800 and
all at 4 400; at 2 800 only the two Trenchwars maps need more.

**By hand.** The fourth level is for a map that is worked on in the editor, where 1 400 to 2 800 polygons are a burden
(rated maps have 184 to 1 274). `vectorise.ts` (`BY_HAND`) starts with an outline tolerance of 8 units, two pixels, and may go to
20, lets regions of fewer than 64 pixels join the ground around them, and adds an inner point only from an
error of 32 levels of 255 on instead of 10. The 24 drawings, without a new drawing:

| | normal | by hand |
|---|---|---|
| polygons, median | 1 340 | 432 |
| polygons, smallest and largest tenth | 792, 2 798 | 233, 1 597 |
| pixels that are ground in only one of drawing and map, median | 1.4 % | 2.2 % |
| mean error of a vertex colour, in levels of 255 | 3.3 | 6.8 |
| scenery kept, of 652 pieces | 651 | 648 |
| starts left out inside rock | 1 | 2 |

18 of the 24 have between 159 and 760 polygons. What decides is the inner points, not the outline: at a limit of 24
levels the median is 523, at 48 it is 346 with a colour error of 9.0, while a tolerance of 6, 10 or 12 units
gives 437, 424 and 420. Three busy maps need 1 010 to 1 164. The two Trenchwars maps come to 1 600, 1 450 of
them for the outlines alone, and so does a map of clouds that fade out: held to 1 000 polygons it showed
dark spikes. Eleven of the drawings were looked at beside their normal version. The other levels are what they were.

**Kept drawings.** The server keeps the last 20 drawings (`src/server/keptDrawings.ts`, `data/cache/map-ai/`, 1 GB at most, a
usual one takes 2 MB): the planes as the worker wrote them, its lists, and the request. Any of them is assembled
again in about half a second (three for the largest Trenchwars maps) with another level of detail or without a picture that was barred since, with neither the
worker nor the card, so also during a training.

`assemble.ts` also settles two things the decoder leaves open: ground of an opacity of 200 of 255
and more becomes opaque, and a slit of air one or two pixels wide between ground and a visual
polygon goes to the visual polygon. It adds the spawn points, one flag per team, the props and the
globals. Its three repairs are the only hand-written placement: an opaque front-layer prop whose box holds more than
a tenth of the map's ground is left out (of 22 000 such props in 700 library maps 99 % hold less
than 9 %; the rest are fog and the black frames around some maps, and a frame written a little
off blacks out the map), a start inside rock is lifted into free air above it (up to
72 units) or dropped, and a prop that stands or hangs is moved onto the nearest floor or ceiling
within 64 units, one position cell of the objects network, and set three units into it (the median
of 36 000 such props in library maps); when there is none it is left out. With props named by
their corner, a reach of 28 units and props left where they were written, most standing props hung
in the air or sat in rock after the first training.
A prop of vocabulary version 5 comes as a place, a class and a turn. `assemble.ts` measures the
ground of the finished polygons (`groundField(solidPixels(...))`, not of the drawing they were
traced from), takes the nearest outline of the side its class names within 64 units of the place
(a floor for class 0, a ceiling for 1 and 4, a wall for 3 and 5: on a thin platform the underside
can be nearer than the top, and a tree written there must not hang under it; with no such outline
in reach the prop is left out as unsupported), turns the picture against it
or against the world as the prop says, sinks the attached end three units and lets `placeProp`
work out what the file stores. A free prop keeps its centre, and is left out when the drawing shows
no scenery of its layer where it lies (`undrawnProps`). What it is held to is counted on the planes
the autoencoder gives back for library maps, because a drawing has only such planes, paler than a
map's own and without the small things (`roundtrip-objects.ts DATASET CHECKS 200 DECODED_DIR` after
`reconstruct.py`, with the CHECKS that `python -B scripts/ai/mapgen/roundtrip_objects.py DATASET CHECKS`
writes; 87 maps, 3 551 free props). Over its visible quad a free prop finds a tenth of
what it paints itself in 98.4 % of the props of 160 units and more (the root of the quad's area),
in 96.9 % from 64 to 160 units, in 88.6 % from 24 to 64 units and in 71.3 % of the smaller ones.
So a prop of 64 units and more must find a tenth of its strength over the part of its quad inside
the frame (`DRAWN_SHARE`, `JUDGED_SIZE`): that stops a large panel written a few hundred units off.
A smaller one must lie where the drawing shows any scenery of its layer, 4 % of full strength
within two pixels of its middle (`PAINTED`, the same number in `objects.py`; the worker rounds the
scenery planes to the bytes of the planes file once and gives the objects network those bytes, so
both judge the same number). Those are the places
the objects network is given for a free prop, and the layer it may choose is one in which the
drawing shows scenery where the class may lie, so the check fails only where the drawing shows
none of that layer at all. On the autoencoder's planes of the 87 maps these rules leave out 9.3 %
of the real free props, the ones it lost altogether, and 0.48 % on the maps' own planes. Strips
thinner than a pixel and props mostly outside the frame are not judged. The first version asked
for half the strength of every free prop, counted on the maps' own planes (0.43 % lost): on the
autoencoder's planes that loses 48 % of the real free props, and the first drawings of the second
model lost a quarter of their scenery to it, one of them 234 props of 244. Attached props are not
held to the coverage: their final place moves when they are set on the outline. A collider goes
where its prop goes.

Spawn points of a map lie in one air space in the modes where library maps keep to that
(`ONE_REGION` in the worker: RSCS 99.7 %, Hold the Flag 98.8 %, Deathmatch 97.6 %, Capture the Flag
95.6 %, Trenchwars 99.5 % of the spawn points in the region of the map's first flag or start):
air with room for a soldier is labelled by connected region (`regions_of`: only polygon types that
stop every soldier divide it), the first spawn point goes into one of the large regions and every
later one into the same. Climb (79 %: boxes for the team that does not climb), Dodgeball (45 %: two
courts) and Infiltration (93.9 %) are left alone.

A drawing that follows a layout map takes the plan of its spawn points from that map as well
(`plan_of` in the worker, `layout` in `ObjectsNet.generate`). It is written with at least as many
starts, flags and kits of each kind as the layout map has, as far as the habits of the mode allow,
the i-th within one block of the layout's scale (256, 128 or 64 units) of the layout map's i-th,
and any further one within that reach of any of them, wherever the drawing has standing room
there. The one air space comes first: a spot is looked for inside the region the spawn point must
lie in (in the modes of `ONE_REGION`), so a spot of the layout map across a wall gives way to that
region, and the two flags of a Capture the Flag drawing are not split over two air spaces while
the first one has room for both. A kind the layout map
does not have, or has no room for, is written as before. The objects
network writes the list, may add to it, and chooses where exactly each one stands. Left to itself
it mixes the teams and is sparing with starts: in thirteen drawings of the second model half the
Capture the Flag maps had a start nearer the other team than its own, one in four had both flags
with their teams and most had a single start for a team, where none of 208 Capture the Flag maps
rated four stars and more has such a start, 99 % have both flags at home and 96 % have two starts
and more for each team (`measure-spawns.ts`). The map network's marker planes do not know the
sides either. The autoencoder shows a real spawn point in its own plane at a fifth of full
strength or more in 99 % of the cases (168 library maps), but the plane of the other team shows a
tenth or more at 54 to 64 % of the team starts, and the spawn points read off the same drawings
(`--spawns drawn`) were mixed in every map that had both teams. A third of the Capture the Flag
maps the networks learn from have a start nearer the other flag than its own; in the rated ones
it is one in a hundred.
There are no playability gates: the owner judges maps by eye.

`DATASET` in the commands below is `run/dataset`, which a training removes when its model is installed.
`npx tsx scripts/ai/train-mapgen.ts --stop-after export` makes one without training anything. The run
then waits as an unfinished training: `--resume` goes on with it, **Discard** in the panel removes it.

```
node --import tsx scripts/ai/mapgen/generate.ts --mode ctf --seed 1 --count 4 --sheet exports/ai-maps/ctf.png
node --import tsx scripts/ai/mapgen/roundtrip.ts --sample 200 --out report.json   # raster → polygons → raster on real maps
python -B scripts/ai/mapgen/reconstruct.py DATASET autoencoder.pt OUT NAME…       # what the autoencoder keeps of a real map
python -B scripts/ai/mapgen/polish_decoder.py DATASET autoencoder.pt OUT.pt cuda   # truer colours, the encoder untouched
npx tsx scripts/ai/mapgen/install-decoder.ts OUT.pt                               # makes the polished one part of the installed model
python -B scripts/ai/mapgen/view.py DATASET OUT.png --name ctf_ash               # the planes of library maps as pictures
node --import tsx scripts/ai/mapgen/render-map.ts OUT.png A.pms B.pms --label     # maps as the game draws them; --outline frames the scenery of the middle and front layers
```

**Checking a model against the library.** After a training, draw the same seeds and layout maps
with the earlier model (`--models data/generator/mapgen/backup-…`) and with the new one, and count
both against the rated maps of the mode. The drawings of 2026-12-21 were judged this way:

```
node --import tsx scripts/ai/mapgen/layout-maps.ts ctf 6                           # rated maps of a mode, as --layout
node --import tsx scripts/ai/mapgen/generate.ts --mode ctf --seed 9100 --count 6 --layout A.pms,B.pms --out DIR
node --import tsx scripts/ai/mapgen/measure-shapes.ts --folder DIR --prefix ctf-    # pieces of ground, holes, roughness, corners and steps of the outline
node --import tsx scripts/ai/mapgen/measure-shapes.ts --library 120 --mode ctf --stars 4
node --import tsx scripts/ai/mapgen/measure-spawns.ts --folder DIR --prefix ctf-    # teams apart, flags at home, stacked kits
node --import tsx scripts/ai/mapgen/measure-objects.ts --folder DIR                 # scenery and colliders against the ground
node --import tsx scripts/ai/mapgen/compare-sheet.ts OUT --folders BEFORE,AFTER --labels BEFORE,AFTER --colliders
python -B scripts/ai/mapgen/measure_markers.py DATASET autoencoder.pt 6             # what the marker planes know of real spawn points
```

Three faults of a drawing stand in the report that `generate.ts` prints for every map: `steps`, the
share of the outline that shows the steps of the pixels because its smooth line crossed another one,
`plainBent`, the share of the ground drawn with a plain texture on which the finished polygons
bend it by more than 0.15, and `smeared`, the share of the ground on which they pull it to more than
twice its usual size or squeeze it to less than half. In the 24 drawings of the table above `steps` is
0 to 0.01, `plainBent` 0 to 0.36 with a median of 0.02, and `smeared` 0 to 0.04 with a median of 0.003.
`measure-shapes.ts` reads `smeared` and the outline from the finished polygons: CTF drawings have 2.3 corners per 100 units, rated CTF maps 1.1. `measure-objects.ts` sorts
props by the rule of `objects.classify`, so its shares can be compared with what the network was
taught.

**Truer colours without a new training.** The autoencoder gives every colour channel back a little
off on its own (about 0.02 of the full range on opaque pixels), which shows as a slight tint on
grey rock and in dark maps. `polish_decoder.py` trains the decoder alone for another half hour with
two extra terms, one for the difference between the channels and one that counts an error against
how bright the colour is. The encoder stays as it is, so the latents, the map network and the
objects network stay valid. It writes nothing unless the colours got clearly better on the held-out
crops and the outlines did not get worse. Install the result with `install-decoder.ts`, never by copying it
over `autoencoder.pt`: the command checks that it was made from the installed autoencoder, makes a backup and
writes the new scores and digests into `model.json`. A new autoencoder with these terms in its own loss would
do more, and needs a full training.

## Commands

| Command | What it trains | Main outputs in `data/generator/` |
|---|---|---|
| `npm run train:mapai -- cuda` | Map AI | `mapgen/` |
| `npm run train:generator -- cuda` | Spatial VAE and mode recogniser | `model.json`, `previous.json`, `recognition.json`, `trained-maps.json`, `training-report.json` |
| `npm run train:visual -- cuda` | Scenery and texture models | `visual.json`, `visual-previous.json`, `visual-cache/` |
| `npx tsx scripts/ai/scenery-sheets.ts make\|next\|check\|status` | Nothing. Contact sheets of the scenery art for a vision model to describe, and the checker of its answers | `scenery-descriptions/` (and the sheets in a folder on the Desktop) |

The device is `auto`, `cpu` or `cuda`. The administration panel starts the same drivers.
`npx tsx scripts/ai/train-visual.ts expand` trains nothing: in about a minute it makes the catalogue, the
corrections and the companions of `visual.json` anew from the last scenery training, with today's exclusions
and descriptions. The reviews of pictures made since still wait for a full scenery training.

All of them ask `src/server/trainingStore.ts` which maps may be used (`trainingLibrary`): an excluded
map is left out with every copy of its file, also after it was deleted. When the record of an excluded
map gets other bytes (the map was edited, or another file of its name got a label), or an
excluded map is saved over a map with a category, a record
`excluded|<checksum>/<size>` keeps the old or the new bytes excluded. When many of the ratings or the
exclusions the last training knew are gone (a lost or damaged file, an older copy put back), it refuses and names how many;
**Rate and sort** and the training page offer to add them from that training. The snapshot of before
a large loss is kept as `trained-maps.previous.json`. Every trainer first copies the ratings and the rest of
the owner's work (`src/server/ownWork.ts`).

All three trainers take one shared mutex (`data/generator/training.sqlite`), so only one of them
uses the GPU at a time. The tools that use the card and are started by hand (`worker.py --once` through
`generate.ts`, `polish_decoder.py`, `reconstruct.py`, `measure_markers.py`) take it with
`gpu_budget.training_lock()`. The labels trainer calls `gpu_budget.configure()`: the
memory limit is what is free at start minus a reserve for the desktop (at least 1 GiB, or 10 % of
the card). Set `SMS_GPU_BUDGET_MIB` to pin a smaller limit. The visual trainer sizes its own image
bank from the free memory (`training_memory.py`).

## Labels pipeline

`train-generator.ts` runs three stages. The first two store digests of their inputs in
`<workspace>/training-run/run.json`. A stage with unchanged inputs and complete outputs is reused,
so a failure or a cancel in a late stage keeps the earlier ones. The digests cover the library
index (checksum and size of every map), the label snapshot, the trainer scripts and the device.

```
npx tsx scripts/ai/train-generator.ts [auto|cpu|cuda]
    [--workspace DIR]      experiment mode: read labels from data/generator, write only below DIR
    [--fresh]              ignore the journal and repeat every stage
    [--keep]               keep the stage files after publishing (always on in experiment mode)
    [--stop-after STAGE]   measure | recognition | publish
```

1. **Measure** scans the library, groups related maps, applies labels and source weights, and
   writes `samples.jsonl` and `measure.json`. Each example includes a terrain raster, gameplay
   measurements and recognition features. Related maps share a validation split.
2. **Recognition** runs `train_generator.py`. It trains the spatial VAE in `spatial_model.py` and
   passes its embeddings to `recognize.py`. The output is `model.part.json`. The spatial report
   records validation and resource usage.
3. **Publish** checks the report and preserves the installed one in `previous.json`. It writes the
   report, recognition results, training checkpoint, evaluation history and the comparison of the
   runs. Logs and a failure note help diagnose interrupted runs.

## Building library

Run `node --import tsx scripts/ai/mine-prefabs.ts WORKSPACE --review` after measurement. It
uses only training families without the maps you excluded, reads the visual cache and writes `prefabs.json`, a random
`buildings.png` sheet and numbered review pages to the workspace. The optional
`rejected-buildings.json` contains an array of IDs to omit on the next run. Inspect the results
for terrain fragments, repeated silhouettes and mismatched props. The editor reads a reviewed
version-1 library of up to 4 MiB from `data/generator/prefabs.json`. Keep it separate from
`data/editor-prefabs.json`. The source and non-stock files are recorded on each entry.

Manual placement retains the source materials, collision types and prop layers.

## Scenery descriptions

`scenery-sheets.ts` lets a vision model, for example GPT, describe the scenery art from contact sheets.
It needs the visual cache (`npm run train:visual` once) and reads `assets.json`, `images-224.bin` and
`maps.jsonl` from `data/generator/visual-cache/`.

* `make` groups identical and mirrored pictures, leaves out pictures with nothing visible and pictures
  that are already described, sorts the rest by original size into six bins (up to 32, 64, 128, 256, 512 px and larger)
  and renders sheets of 4 × 4 numbered cells (`--cols`, `--rows`). Each cell shows the 224 px render on
  grey with the original size. JPEG by default (`--format png`). The sheets go to
  `Desktop/Soldat scenery sheets (temp)` (`--out DIR`; with `--store DIR` to `DIR/sheets`) with one JSON manifest per sheet and an
  `index.html` for browsing. The page accounts for every file: pictures in cells, copies that share a
  cell, and the files that are not on the sheets with the reason (described in another build, nothing
  visible, unreadable). A new build deletes only the sheet files of older builds in that folder.
  `--redo-below 0.5` rebuilds the pictures described with a lower confidence, `--all` everything,
  `--per-bin N` a few sheets per bin for a preview. `--append` keeps the current build and adds the
  pictures it does not show yet (for example art from new maps) as extra sheets with the next numbers;
  existing sheets and answers stay valid.
* `next [--count 5] [--by uses|size] [--spread]` lists the next sheets without a valid answer: image,
  answer file and the cells (file name, size, number of maps that use it). The most used sheets come
  first (in build b001, 300 of 896 sheets hold 82 % of the scenery placed in maps, 450 hold 90 %);
  `--by size` keeps the sheet order. `--spread` picks sheets across all size bins, for a pilot.
* `check` validates the taxonomy and every answer, then writes `descriptions.jsonl` (one line per file,
  keyed `scenery/<file name>`; every copy of a picture gets the same description, the newest answer
  wins) and `summary.json`, and refreshes `index.html`. It exits with 1 while an answer needs fixing, and writes
  nothing when a file described so far would lose its description.
* `status` prints the progress of every build.

Everything except the sheets lives in `data/generator/scenery-descriptions/`: `taxonomy.json`
(categories with subcategories, roles, layers and `aliases` for renamed names), `builds/bNNN.json`
(which pictures are in which cell, so answers stay valid after the sheets are deleted), and
`answers/bNNN/sheet-NNNN.json`. Every command takes `--store DIR` for a dry run elsewhere. The prompts
for the describer are kept outside the repository.

Pictures described as `unsuitable` (signatures, dedications, logos, adverts, nudity, gore, broken files) are
neither learned nor placed by the Map AI, and identical copies follow what the owner decides for one of them
(`barredArtwork` in `src/server/sceneryLabels.ts`). An own review always wins over the description.

The editor searches its pictures by category, subcategory, tags and caption (`src/client/editor/scenerySearch.ts`). The words
of another language for the English ones stand in the part `search` of its language file
(`node scripts/texts.mjs words "crate" "skrzynia, paczka"`).

## Corrections

The editor posts a generated map it opens to `/api/editor/scenery-corrections/draft` when the map has
scenery (the server keeps it when it also has at least eight polygons and parses cleanly). A later save
with the same collision terrain and other scenery is stored next to it in `data/generator/corrections/`
(`<terrain key>.generated.pms`, `.corrected.pms`, `.json` with the name, checksum and size of the saved map), up to 500 MB. The pairs
are kept for a later version of the objects network: the current training does not read them yet.

## Tests

Run `npm test` for the stage journal, cancellation, model publication, admin routes, library,
editor, Map AI and translation checks. Run `npm run test:py` for Map AI, recognition, scenery and memory
budgets (`python -B -m unittest discover -s tests -p "test_*.py"`, with `python3` outside Windows). Set
`CUDA_VISIBLE_DEVICES` to `-1` for CPU-only checks (with an empty string PyTorch still sees the card on Windows).
