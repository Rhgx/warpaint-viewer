# Custom war paints

The panel under the viewer lets you import, edit, and export war paints:

- **Files** replaces any single texture the selected recipe reads, with PNG,
  JPG, WebP, TGA, VTF, or PSD, and an optional separate alpha mask. See
  [Linked textures](#linked-textures) to have them reload as you save.
- **Package** mounts a Source asset archive (`.zip` or `.vpk`) whose textures
  then take priority over the built-in ones. Archives that keep their textures
  under `materials/` at any depth are read as authored; an archive with no
  `materials/` directory is treated as if its root were one, and its files are
  matched to a recipe by name when no path matches.
- **Definitions** imports a war paint's own definitions: the two JSON files a
  custom paint ships (its operation and its definition, under any file names),
  or a whole `proto_defs.vpd`. Imported paints appear in the catalog under
  **Imported definitions**. JSON definitions are resolved against the base game
  definitions in `public/data/protodefs-base.bin`, so a paint that reuses a
  stock operation template still resolves.
- **Export** packages edited textures and imported definitions as a folder
  `.zip`, or as a `.zip` containing a game-ready `.vpk` and its README.
  Definition exports require the
  [custom_items_games](https://github.com/ficool2/custom_items_games) client
  plugin and TF2 must be launched with `-insecure`; stock TF2 rejects modified
  `proto_defs.vpd` files during startup.

## Linked textures

A texture you pick, or drop on its slot in **Files**, updates on the weapon when
you save its file. A chain icon marks these textures. A broken chain means you
have to pick the file again after each save, as with files over 128 MB in Firefox
and Safari. Reloading the page removes the links, and separate alpha masks do not
update.

A PSD can keep its layers. It must be RGB or Grayscale with 8 bits per channel,
saved with **Maximize PSD Compatibility** on. The first saved channel in the
Channels panel (such as `Alpha 1`) becomes the alpha: shine on a paint,
transparency on a sticker. Without one, the image's transparency is used.

## Definitions and export

Appending a definition creates a new war-paint index that no owned item refers
to. The [tf2warpaints](https://github.com/Mince1844/tf2warpaints) server plugin
provides chat commands for giving players those war paints while testing and
authoring them. Overwrite mode instead reuses the index of an existing war
paint.

**New War Paint** in the Definitions tab starts a paint from one of the stock
operation templates, with the texture layers, stickers, and inner wear that
template has and the weapons its stock paints use. It is added to the imported
JSON definitions (or starts a set named New war paints when none are loaded),
so it is saved and cleared with them. Template textures this viewer does not
ship are replaced with neutral ones. A loaded `proto_defs.vpd` has to be cleared
first, because JSON paints cannot be added to a whole container. A generated
paint can be renamed or deleted from its row; deleting the last one clears the
set. The form also links up to three stock paints that use the chosen template.
When a stock paint is selected, the form can start from a copy of it instead,
which keeps its stages and textures under a new name. A stock paint that sets a
separate operation for each weapon and wear cannot be copied yet.

In the editor, a sticker that draws one of several images per seed (as Yeti
Coated does) lists them under **Variants** beside its placement values. Each
variant has a relative weight and shows the chance it gets; a variant can be
added, removed, given its own image, or clicked to preview it regardless of the
seed, and **Equal Weights** resets every weight to 1.

Some stock paints (the Warbird and Gentlemanne's collections, the paints the
Mk.II series is based on, and others) set a separate operation for each weapon
and wear rather than one for the whole paint. They open in the editor too: it
edits the operation for the weapon and wear selected in the viewer, as the
line at the top of the editor says, and exports every operation together.

Archives and definition files can also be dropped anywhere on the panel. Nothing
is uploaded anywhere. Imported package and definition files, along with
definition edits, are saved locally in the browser and restored or offered for
recovery after a reload.

**Clear Workspace** in the panel header removes all of it in one step: the
imported archive, the imported definitions, every draft belonging to them, and
any replaced texture files. Viewer settings and drafts for built-in war paints
are kept. It asks for confirmation and names what it will delete first.
