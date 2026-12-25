# Finding similar and draft maps

This guide is about **Find similar maps** and **Similar pictures**. The copies of one map are listed in its details under **Copies of this map**. To find all copies in the library and remove them, use **Clean-up → Near copies**.

In the library, tick maps on the list, then open **More → Find similar maps** in the bar above it. Choose the scope, the similarity threshold and the criteria you care about. Of the ticked criteria the terrain counts most, so a renamed copy with other scenery is found with the settings the window opens with. **Compare these two** opens a pair in the comparison window. Examples:

- **Different name, similar map.** Turn on **Terrain shape** and turn off **Map names**. Compare the silhouettes of both results. The terrain mask takes the relative layout of the polygons into account, so moving the whole map does not rule out similarity.
- **Replaced or renamed decoration.** Open **Clean-up → More → Similar pictures**. You get pairs of specific graphics, also inside one selected map. You can compare the names separately. In **Find similar maps** the scenery criterion rates how similar the sets of decorations on two maps are.
- **Copies outside the selected group.** For the selected maps, turn on **Also compare with the rest of the library**. Each result pair will include at least one item from the selection.
- **Draft versions.** In the results you can show all pairs, only pairs with a draft name, or hide them (**Show all pairs**, **Only pairs with a draft marker**, **Hide pairs with a draft marker**). In **Similar pictures** this choice applies to individual graphics. In the library, type `is:draft` for maps or `is:draft-scenery` for maps that use scenery with a draft name. A minus excludes those items, for example `-is:draft -is:draft-scenery`. Markers such as `beta`, `wip` and `v2` are only a hint from the name: the author may have published a final version under such a name.

For large sets, the tool picks candidates before the exact comparison and shows up to 500 of the highest-ranked pairs. In **Find similar maps** the scenery appearance criterion considers at most the 48 most used sceneries of a map. The percentage score is for looking at similar versions. Whether a file is merged during cleaning is decided by its content.
