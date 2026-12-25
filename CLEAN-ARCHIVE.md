# Clean Soldat map archive

## One pack from an archive and the maps installed in the game

1. In the Map Studio settings, check the **Main Soldat / OpenSoldat installation folder**. Then open **Clean-up → More → Clean archive** and choose the main folder of the archive as the source, for example an extracted copy of the SMA archive. Keep **Loose maps and assets**, **Compressed packages** and **Append a content hash to asset names** selected.
2. Select **Merge maps from my Soldat installation** and **Include maps with missing artwork and write missing/<map>.txt**. Map Studio also reads the `maps` folder of the installation and, if it exists, `downloads/maps`.
   **Limit map filenames to 16 characters before .pms** is on by default, because some older server tools cannot use longer names. A longer name is cut; when the short name is taken, the map gets the first ten characters and a code. Turn the option off when server map lists have to go on matching: only `report/plan.json` says which map became which file.
3. Choose **Analyse archive**. After the analysis, the **Maps for export** count also includes the **Exported maps with a missing file report**. Map Studio removes unused scenery entries, matches file names with the references in the PMS and writes the `.pms` extension. Identical results share a file. Different versions with the same name can get separate names.
4. The analysis shows how much space it takes and how much the clean copy needs; both together are about twice the size of all different files. **Discard** removes an analysis you do not want to export. Choose **Export clean copy → Download game ZIP**. If you still want to fix something in Map Studio, click **Add exported maps to the library** and pick the added folder as a source. When the fixed maps are packed, Map Studio checks their dependencies again. The report keeps the original names of files that are still missing.
5. Your ratings, categories and exclusions belong to the exact map files you gave them to. Maps that the clean copy changes start without them. If you have rated the maps of your game, use the clean copy as an extra source of maps instead of replacing them.
6. To replace the library in the game all the same, first see whether the analysis names installed maps that could not be read: they are not in the clean copy, so close the program that uses them and analyse again. Then move the current `maps` and, if present, `downloads/maps` to a backup outside the installation. Extract the ZIP into the folder that contains `soldat.exe`. It should then contain `maps`, `scenery-gfx`, `textures` and, for incomplete maps, `missing`. Other game assets also use the graphics folders, so merge them with the content of the ZIP and keep the existing files.

Maps you deleted in Map Studio and maps in the **Exclude** category are left out, with their number in the summary and the list in **Left out maps (CSV)**. They are recognised by terrain, sceneries, colliders and spawns, so also in the original pack. Map Studio remembers deleted maps after the backups were emptied. When a copy of a deleted map is still in the library, only the deleted file itself is left out, not other files with the same content. To export all of them, select **Also maps you deleted or excluded** before the analysis.

An installed map whose asset names already have the content hash keeps its bytes and its name, so its rating, category and exclusion still apply. An excluded map of the installation that keeps its bytes stays in the merged library. Installed maps with other asset names, such as the maps that come with the game, get new names once; what you gave the old file does not apply to the new one.

In the merged library, a clean installed map keeps its name. Otherwise the plain PMS name goes first to the newest dated version. Map Studio reads the file date in the installation and the entry date in the packs, nested ones included. When the dates are equal, the copy from the game wins, then RSCS. Choose **Map versions and dates (CSV)** to compare variants with the same name. The file `report/map-versions.csv` lists the dates, the names after export and the paths to the source releases. An empty date means there is no confirmed file date. A file date is a hint, especially after maps were copied by hand.

The version is chosen by the dates of the source files before cleaning. The finished PMS keeps the date chosen from its sources. When there is no confirmed date, the report leaves the field empty and the file gets the technical date of 1 January 1980, the earliest date ZIP supports. This way the next merge correctly treats such a file as undated.

Every exported map with missing files has one `missing/<final_map_name>.txt` with `Scenery:`, `Textures:` and `Edges:` sections. An entry `old_name -> new_name` shows the name to look for and the name to save the replacement under. Maps that miss the same picture, by its name, date and size, ask for it under one name. The target folders are `scenery-gfx`, `textures` and `textures/edges`, respectively. Terrain edges are optional. Map Studio reports a problem with a detected edge, e.g. a damaged image. The PMS originals whose structure could not be repaired are in `review/maps` next to the export.

## First run

1. In Map Studio, open **Clean-up → More → Clean archive**.
2. Choose the main folder of the collection. Select **Loose maps and assets** for files in folders and **Compressed packages** for ZIP, SMAP, RAR and 7z packs. Click **Analyse archive**. You can close the panel and come back to it. **Cancel archive job** stops the work and removes what it has stored.
3. Check the number of finished maps and the number of occurrences that require review. **Maps requiring review (CSV)** contains the causes and the candidates from other packs. An item matched by its name alone needs a look. The full JSON report contains the sources, the output names and the SHA-256 checksums.
4. Click **Export clean copy**. After the verification, Map Studio shows the full path. Each job has its own folder in `exports/clean-archives`; when you move or delete it, the panel still offers the reports. **Add exported maps to the library** registers only the **`maps`** subfolder as an extra source. You can also do that in the settings. Map Studio recognizes the neighbouring `scenery-gfx` and `textures` folders.

By default, a new job appends a hash of the content to asset names. A name that already has it stays. This matters after you move maps into an existing installation, where e.g. `tree.png` can take the place of the archived `tree.bmp`. The name of a texture also takes the identity of its edges into account. For a separate data folder you can turn this option off and keep shorter names. Maps keep readable names either way, cut to 16 characters unless you turn that option off. When you copy maps into an existing installation by hand, check whether the PMS name is already taken. Adding the folder as a source in Map Studio lets you browse the maps without copying anything into the game.

The game folder in the finished copy consists of `maps/`, `scenery-gfx/` and `textures/`, together with `textures/edges/` if a map has its own edges. `review/maps/` keeps the problematic originals, marked with a checksum. `review/unreferenced/` holds unassigned assets from the game folders. `report/` holds the plan, the CSV files and the list of file origins. Preview folders, text files and files in the older `.pmp` format stay in the source.

## How the copy is made

The target is PMS files and graphics supported by the Soldat 1.7.x line. The move to HD graphics in that version covered sceneries, among other things. That is why both the image bytes and the dimensions stored in the PMS matter when you restore the look of an old map. [Soldat 1.7.1 release notes](https://www.soldat.pl/en/post/soldat-1_7_1-release)

| Stage | What happens | Acceptance condition |
| --- | --- | --- |
| Inventory | Loose files, packs and their contents are read, keeping the original path and spelling. | Missing archive parts, unsupported formats and read limits go into the report. |
| Dependencies | Map Studio looks for the texture, the active sceneries and matching edges in the context of the pack. It takes into account the names stored in the PMS, letter case variants, PNG replacements and the standard files available in the configured installation. | Specific content can be named for every required graphic. An ambiguous choice stays on the review list. |
| Names and fixes | Map Studio assigns portable, short, lowercase names and rewrites the PMS references with the exact spelling. Every map gets the `.pms` extension. Recognized wrong scenery dimensions are fixed, dead definitions are removed and their indexes recalculated. | Identical graphics with different names can share one file in a game folder. Different bytes get separate names. Two textures with the same bytes may need separate names if their edges differ in content. |
| Map deduplication | Map SHA-256 checksums are compared after the right assets are assigned and the references written. The report keeps all occurrences. | Two identical source PMS files with different pack graphics can produce two correct maps. A shared output file requires identical bytes of the final PMS. |
| Verification | The written files are read again, and checksums, header validity and the exact spelling of file references in the export are verified. | The output folder is released once verification passes. File verification does not include a playthrough or starting the game. |

A known modification time helps give the shorter name to one of the versions. The choice of a graphic is decided by its link to the pack of the map. Without dates the choice of name is repeatable by path.

The analysis reads PNG, JPEG and GIF image data and checks that the pixel data and the encoding of older BMP and TGA files are complete. For a damaged BMP or PNG it can also find a complete file under another name. Recovery requires one unambiguous content match and agreement of all preserved bytes. A missing picture is taken from another pack only when that pack contains exactly the same map. If a damaged graphic is used on a map and there is no confirmed copy, the map goes to `review/maps/`.

Collision sectors in a PMS point to polygons numbered from 1. For a reference out of range, Map Studio rebuilds the grid from the geometry of the map, keeps its division and records the repair in the report. This way you can find every map on which the collision lookup changed. [Sector reading in the OpenSoldat engine](https://github.com/opensoldat/opensoldat/blob/develop/shared/PolyMap.pas#L195-L245)

For bot paths, Map Studio clears a reference to a point that does not exist, and keeps its slot in the table and the other connections. If a damaged counter makes a reliable reading of this table impossible, or a scenery in use has an invalid position, rotation or scale, the cause goes into the manual review report.

### Packs in the source

ZIP and ZIP64 are read without an external extractor. Raw RAR and 7z may need Python 3 and the system libarchive library, and a multi-part RAR also needs UnRAR. A missing reader or archive part shows up in the report.

### How to recover another map from the report

1. Open `report/review.csv`. The **Blocked original** and **Reason for review** columns point to the pack, the map and the problem. **Review copy after export** points to the kept original. One map can have several rows with different candidates.
2. If **Canonical map after export** contains a name, open that map in Map Studio. Check **Candidate basis**. A matching checksum of the original PMS confirms identical bytes of the source map, but the graphics in two packs can still differ. A match by name or size requires comparing the look.
3. If you found the right missing file, copy the PMS and the graphics of that pack into a separate working folder with `maps`, `scenery-gfx` and `textures` subfolders. Add the recovered file to the right subfolder under the name the map requires. Run **Clean archive** on that folder. This way you can check a single repair without processing the whole collection again.
