# ComfyUI-87studio

ComfyUI nodes that let **87 Studio** run your ComfyUI workflows (pack version 3).

87 Studio installs (copies) this folder into `ComfyUI/custom_nodes/ComfyUI-87studio`
from Settings › ComfyUI. Restart ComfyUI after installing or updating.

## Nodes (category `87 Studio`)

**87 Studio Input** (`Studio87Input`) — values sent by 87 Studio. The widgets
hold test values used when you run the workflow directly in ComfyUI; 87 Studio
overwrites them for every image.

| Output (fixed order) | Type | Content |
|---|---|---|
| prompt | STRING | general prompt (no characters) |
| negative | STRING | negative prompt |
| combined_prompt | STRING | prompt + each character prompt, joined with `, ` |
| combined_negative | STRING | negative + each character negative |
| characters | STRING | JSON `[{ "name", "prompt", "negative", "position": {x, y} \| null }]` |
| seed / width / height / steps | INT | |
| cfg / cfg_rescale | FLOAT | |
| sampler / scheduler | KSampler combos | connect straight to KSampler |

A workflow needs exactly one input node.

**87 Studio Output** (`Studio87Output`) — connect the final `IMAGE`. Images are
written to ComfyUI's temp folder (`87studio_*.png`, cleared when ComfyUI
restarts) and returned to 87 Studio. Other Save/Preview nodes are ignored by
87 Studio. At least one output node is needed.

**87 Studio LoRA** (`Studio87Lora`, pack version 2+) — applies the LoRAs chosen in
87 Studio (project / character / scene / style). Inputs `model` (required)
and `clip` (optional — leave it unconnected for model-only LoRAs), outputs
`MODEL`, `CLIP`. The `loras` widget is a test value (empty = no LoRA); 87 Studio
overwrites it for every image with JSON `[{ "name", "strength" }]`, where `name`
is the path relative to the ComfyUI `loras` folder (same strings as LoraLoader).
One strength is used for both model and clip. A missing file fails the run with
`LoRA not found: <name>`. If a workflow has several LoRA nodes they all receive
the same list. Typical wiring: checkpoint → 87 Studio LoRA → sampler.

**87 Studio Reference** (`Studio87Reference`, pack version 3) — optional
[SnapRef](https://github.com/ArcAnima/SnapRef) bridge supporting both **Anima
SnapRef** (`SnapRefSimple`) and **SnapRef Moss** (`SnapRefMossAdvanced`).
Inputs `model` (required), `vae` (required), and `clip` (optional — required for
Anima, optional for MOSS-Image); widgets `adapter` (`auto`, Anima adapters, or
`moss:<name>`) and `references` (JSON sent by 87 Studio); output `MODEL`. When
`references` is empty or disabled, `model` is passed through untouched with zero
adapter or encoding overhead. When enabled, 87 Studio uploads active reference
images to ComfyUI's `temp/87studio_refs` folder and sends the reference payload
(per-image strength/weight and mode, fidelity, two-characters, background).
Requires the corresponding SnapRef custom node and adapter weights to be
installed in ComfyUI. Typical wiring: checkpoint → 87 Studio LoRA → 87 Studio
Reference → sampler.

## Save hook (web extension)

When a workflow containing the input node is saved (Ctrl+S, menu Save, Save As),
the extension stores `extra.studio87` in the workflow file:
`{ id, path, api, fingerprint, version, controls }` — the runnable form
(`graphToPrompt().output`), a fingerprint of the graph (`web/studio87-fingerprint.js`,
test vectors in `web/fingerprint.vectors.json`) and the "control after generate"
widgets. Workflows saved before this pack was installed (or with the extension
disabled) must be opened and saved again in ComfyUI before 87 Studio can run them.

No dependencies beyond ComfyUI itself (SnapRef nodes are only needed when using
`87 Studio Reference` with active references).
