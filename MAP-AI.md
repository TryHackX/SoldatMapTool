# Map AI, training and tunnels

The Map AI draws whole maps for a game mode. It has learned from **your own** library: nothing of it comes with the program, and
nothing leaves your computer. This page says how to draw, what your ratings do, how a training runs and where everything lies.
How it works inside, and every command: [scripts/ai/README.md](scripts/ai/README.md).

**Contents:** [Drawing a map](#drawing-a-map) · [What it needs](#what-it-needs) · [Categories and ratings](#categories-and-ratings) ·
[Training the Map AI](#training-the-map-ai) · [Trainings that start by themselves](#trainings-that-start-by-themselves) ·
[Scenery pictures](#scenery-pictures) · [Copies of your work](#copies-of-your-work) · [Tunnels](#tunnels)

## Drawing a map

**New map → AI map**, choose a game mode, press **Generate**. A request takes from a few seconds to about a minute. The terrain with
its polygon types, colours and shading, the texture, the sky, the weather, starts, flags, kits, colliders and every piece of scenery
come from the networks. Click a drawing to open it in the editor; it is an ordinary map from then on.

- **Base the layout on** a map you rated four stars or more, on a map of your choice, or on nothing. The slider says how
  closely that map is followed. From nothing you get the look of a mode, but seldom a plan that makes sense.
- **A map of your choice** is searched for by name, or taken from the details of a map: **More → Draw on the plan of this map**. New maps
  keep its plan (the broad layout, the size, the places of starts and flags), with its style and colours when you want them, or they are
  the whole map with a few changes. A map you excluded cannot be chosen.
- **Another number of polygons** takes less than a second and draws nothing anew: the buttons under a drawing. **For editing by hand** gives
  mostly a few hundred polygons, with corners only where the outline turns.
- **More like this** under a drawing you like draws new maps on its plan and in its style, or the same map with only small changes.
- The last 20 drawings wait under **Drawn earlier**, also after you close the program. A mark shows which ones you opened or saved.
- **Size** follows the maps of the mode, or is small, medium, large or your own width and height.
- **Advanced** holds **Scenery**, **Polygon detail**, **Symmetry** (for a map drawn from nothing), the seed, how strictly to follow the mode and
  **In the style of my highest-rated maps**.
- Every drawing shows its seed. The same seed with the same settings draws the same map again.
- A drawing that repeats a map of your library is drawn again, twice at most. The window says in plain words when one is still that
  close, or lacks flags or starts. It never refuses a map: look at it, then try it in the game.

What it does not do: it draws no bot paths, and it does not check whether a Climb map can be climbed.

## What it needs

- **Drawing** needs a trained model and a graphics card; on the processor alone it works, but slowly. Without a model the window opens on
  **Blank map**, which always works.
- **Training** needs Python 3.10 or newer with PyTorch, NumPy and Pillow (`python` on Windows, `python3` elsewhere), a strong graphics
  card (it was made on one with 12 GB), some 12 GB of free system memory, about 12 GB on the disk for 13,000 maps, and a large
  library: a few hundred maps are the least the program accepts, and thousands are what makes good drawings.

Everything of this is checked in the first seconds of a training, and what is missing is said in a sentence. **Settings → Problems** says at any
time whether Python, PyTorch and the graphics card are ready.

## Categories and ratings

They decide what is learned: the **category** of a map is its game mode, the **stars** steer the style, and an **excluded** map is never
learned from. Open them with **Rate and sort** above the map list, or change a single map in its details.

- **Rating many maps**: filter (for example **Unrated** and **Climb**), then **Rate these maps**. The next map is there at once, saving
  happens in the background. **1–5** gives stars (with Shift half a star), **0** clears them, **Enter** confirms the mode the AI suggests,
  **Shift+Enter** takes its second guess, **X** excludes, **F** is full screen. **→** puts a map at the end of the queue, **S** leaves it until the next
  training, **←** goes back. Up to 32 steps can be undone, also after a restart.
- **What the AI thinks** stands above your stars, for a map you have rated as if it did not know your rating, and an arrow shows how it
  moved since you opened the window. The list can be ordered by it: best, weakest, most uncertain, or where you two differ most.
- **More filters** has your own categories, **Rate from list** (pasted names or a text file, saved under a name and resumed later) and the
  **Copies of excluded maps**. When you exclude a map, the window offers to exclude the ones with the same ground too.
- **Your word follows the map.** Saved in the editor under its own name, renamed, moved or brought back from the backups, a map keeps
  its stars, category and exclusion. A copy under a new name gets the category or the exclusion, and you give it its stars.

## Training the Map AI

**Settings → AI training → Train the Map AI**, or `npm run train:mapai -- cuda`. The page asks for a password of its own, because a
training runs for hours and replaces the model.

| Button | Time on an RTX 3080 Ti | What it does |
|---|---|---|
| **Train the Map AI** (the first one) | about 10½ hours | an hour for the network that reads maps, six for the one that draws terrain and colours, three for the one that places scenery and objects |
| **Train further** | about 4 hours | goes on with the two long networks from where they are. Use it when more time made the drawings better, or after you rated and added maps |
| **Completely from scratch** | about 10½ hours | learns only from the maps you have now. The only one that forgets what an excluded map once taught |
| **More** → from scratch, first network kept | about 9½ hours | possible while most of the library is the one that network learned from |

- **It checks itself.** One family of maps in twenty is never learned from. The best state on those maps is kept, and a long network
  stops when they no longer get better. At the end the new model and the installed one are measured on the same maps. When the new one is
  clearly worse, nothing is installed: the page shows both, mode by mode, and you choose **Install it anyway** or **Discard**.
- **Cancelled, failed, power gone:** nothing is lost. **Finish it** goes on where the training stopped, with the maps and ratings of the day it
  began, minus the maps you excluded since. **Discard** deletes its files. In a terminal: `--resume` and `--fresh`.
- **Pausing**, for example for a quiet night: `powershell -ExecutionPolicy Bypass -File scripts\pause-training.ps1`, and the same with `-Resume` to go on.
  The graphics card goes idle within seconds and the pause costs no training time.
- **While it runs**, leave the computer to it: no games and nothing heavy beside it. When a training dies because another program took the
  memory of the card, it starts again by itself from its last checkpoint.
- The replaced model is kept in `data/generator/mapgen/backup-…`; the work files (several GB) go after a successful run.
- **Before the first long training** try the machine in five minutes: `npx tsx scripts/ai/mapgen/rehearsal.ts cuda` runs a whole small training on
  made-up maps in a temporary folder and says step by step what works.

The reason a training ended with stands on the page, the whole log in `data/logs/training-<date>.log`.

## Trainings that start by themselves

The small ones: the recognition of game modes with the estimates of stars (about two minutes, after 20 changed maps) and the labels of
scenery pictures (after 8 reviewed ones). They wait for three quiet minutes and at least 45 minutes since the last one. Change that or switch
it off under **Settings → AI training → Training by itself, and the graphics card**. The Map AI is never trained by itself: that is your decision.

When many of the ratings or exclusions the last training knew are gone (an older copy was put back, a file is damaged), no training starts;
the page and the ratings window say how many are missing and offer to bring them back.

## Scenery pictures

- **Never use this picture in generated maps** keeps a picture and its identical copies out of drawings. Signatures, logos, adverts, nudity and gore
  come with the box ticked; your choice wins.
- **Settings → AI training → Pictures** has the review of uncertain pictures and the whole catalogue. **Train visual AI** there (or
  `npm run train:visual -- cuda`) learns what a picture shows and what it stands beside; the suggestions of the review come from it.
- For better recognition install `transformers`, `tokenizers` and `safetensors` and run `python scripts/ai/fetch_siglip.py` once. It downloads one
  model with fixed checksums; everything afterwards works without the internet.
- The tab **Assets** of the editor finds pictures by what they show. New pictures get into it with a new description; **Pictures** says how many wait
  and which command to run.
- The **Scenery assistant** of the editor finds objects worth a look and offers others for their place. With **Learn from edits** it learns from what you
  add, remove and replace; **Forget session** takes that back.

## Copies of your work

Ratings, categories, exclusions, corrections, tags, settings and drafts (about 3 MB) are copied to `data/backups/own-work/` before the first change of a
day, every two hours while you work, when the program ends and before every training, and to a folder on another disk when you choose one in
**Settings → Copies of your work**. The first and the last copy of 14 days and one of each of the last six months stay, and always the one with the most
ratings. **Put a copy back…** shows the numbers before and after and copies the present state first.

## Tunnels

**Tunnel (T)** in the editor adds a climb tunnel to the open map. Draw the route from start to flag, or let **Automatic route** make one in the
middle of the view. Choose difficulty, colours and width, press **Another version** until you like it, watch a simulated soldier try it, then **Insert
tunnel**. Every change is one undo step.

- Shift+click on the line adds a bend, Alt+click on a knot removes it. An inserted tunnel can still be changed: drag a bend, or open **More** for the
  landing height, bounce and width of a section and to compare several versions of it.
- **More** also holds the length and direction of an automatic route, chambers, obstacles, the surfaces, the seed, two examples and the
  **Climb movement library** (five small practice maps). **Library style and comparison** takes gaps, rises and landing widths from the climb maps you
  choose, when you press **Apply library style**.
- Until **Finish tunnel** turns it into ordinary polygons, the map is saved as a project (`.smaproj`), because a `.pms` cannot hold the way a
  tunnel is edited.
- The soldier moves with the values of Soldat 1.7.1 and jumps like recorded players did. When he gets stuck, the map says where.
