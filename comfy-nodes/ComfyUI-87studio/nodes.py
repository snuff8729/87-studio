import json
import os

import numpy as np
from PIL import Image, ImageOps
import torch

import comfy.samplers
import comfy.sd
import comfy.utils
import folder_paths

CATEGORY = "87 Studio"


def _char_list(characters):
    """Parse the characters JSON; anything invalid becomes []."""
    try:
        data = json.loads(characters) if isinstance(characters, str) else []
    except (ValueError, TypeError):
        return []
    if not isinstance(data, list):
        return []
    return [c for c in data if isinstance(c, dict)]


def _join(base, chars, key):
    parts = [base] + [c.get(key) for c in chars]
    return ", ".join(p.strip() for p in parts if isinstance(p, str) and p.strip())


class Studio87Input:
    """Values from 87 Studio. Widget values are test values used when the
    workflow is run directly in ComfyUI; 87 Studio overwrites them per image."""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "prompt": ("STRING", {"multiline": True, "default": ""}),
                "negative": ("STRING", {"multiline": True, "default": ""}),
                "characters": ("STRING", {"multiline": True, "default": "[]"}),
                "seed": ("INT", {"default": 0, "min": 0, "max": 0xFFFFFFFFFFFFFFFF}),
                "width": ("INT", {"default": 832, "min": 64, "max": 16384, "step": 8}),
                "height": ("INT", {"default": 1216, "min": 64, "max": 16384, "step": 8}),
                "steps": ("INT", {"default": 28, "min": 1, "max": 150}),
                "cfg": ("FLOAT", {"default": 5.0, "min": 0.0, "max": 30.0, "step": 0.1, "round": 0.01}),
                "cfg_rescale": ("FLOAT", {"default": 0.0, "min": 0.0, "max": 1.0, "step": 0.01}),
                "sampler": (comfy.samplers.KSampler.SAMPLERS,),
                "scheduler": (comfy.samplers.KSampler.SCHEDULERS,),
            }
        }

    RETURN_TYPES = (
        "STRING", "STRING", "STRING", "STRING", "STRING",
        "INT", "INT", "INT", "INT", "FLOAT", "FLOAT",
        comfy.samplers.KSampler.SAMPLERS, comfy.samplers.KSampler.SCHEDULERS,
    )
    RETURN_NAMES = (
        "prompt", "negative", "combined_prompt", "combined_negative", "characters",
        "seed", "width", "height", "steps", "cfg", "cfg_rescale", "sampler", "scheduler",
    )
    FUNCTION = "run"
    CATEGORY = CATEGORY
    DESCRIPTION = "Values sent by 87 Studio (prompt, characters, seed, size, sampler settings)."

    def run(self, prompt, negative, characters, seed, width, height, steps, cfg,
            cfg_rescale, sampler, scheduler):
        chars = _char_list(characters)
        return (
            prompt,
            negative,
            _join(prompt, chars, "prompt"),
            _join(negative, chars, "negative"),
            characters,
            seed, width, height, steps, cfg, cfg_rescale, sampler, scheduler,
        )


class Studio87Output:
    """Result images for 87 Studio. Saved to ComfyUI's temp folder (cleared
    by ComfyUI on restart); 87 Studio downloads them via /view."""

    def __init__(self):
        self.output_dir = folder_paths.get_temp_directory()
        self.prefix = "87studio"  # files: 87studio_00001_.png

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"images": ("IMAGE",)}}

    RETURN_TYPES = ()
    FUNCTION = "save"
    OUTPUT_NODE = True
    CATEGORY = CATEGORY
    DESCRIPTION = "Sends the connected images back to 87 Studio."

    def save(self, images):
        full_folder, filename, counter, subfolder, _ = folder_paths.get_save_image_path(
            self.prefix, self.output_dir, images[0].shape[1], images[0].shape[0]
        )
        results = []
        for image in images:
            arr = np.clip(255.0 * image.cpu().numpy(), 0, 255).astype(np.uint8)
            file = f"{filename}_{counter:05}_.png"
            Image.fromarray(arr).save(os.path.join(full_folder, file), compress_level=4)
            results.append({"filename": file, "subfolder": subfolder, "type": "temp"})
            counter += 1
        # `images` = ComfyUI's standard preview key (shown when the workflow is
        # run directly in ComfyUI). 87 Studio reads only `studio87_images`.
        return {"ui": {"studio87_images": results, "images": results}}


def _lora_list(loras):
    """Parse the loras JSON `[{name, strength}]`; anything invalid becomes []."""
    try:
        data = json.loads(loras) if isinstance(loras, str) and loras.strip() else []
    except (ValueError, TypeError):
        return []
    if not isinstance(data, list):
        return []
    out = []
    for item in data:
        if not isinstance(item, dict):
            continue
        name = item.get("name")
        strength = item.get("strength", 1.0)
        if not isinstance(name, str) or not name:
            continue
        if isinstance(strength, bool) or not isinstance(strength, (int, float)):
            continue
        out.append((name, float(strength)))
    return out


class Studio87Lora:
    """LoRAs chosen in 87 Studio. The `loras` widget is a test value used when
    the workflow is run directly in ComfyUI; 87 Studio overwrites it per image
    with JSON like [{"name": "folder/file.safetensors", "strength": 0.8}]
    (name = path relative to the ComfyUI loras folder, as in LoraLoader)."""

    def __init__(self):
        # (full path, mtime) -> loaded LoRA state dict; only the LoRAs of the
        # last run are kept, and a replaced file (new mtime) is loaded again
        self.cache = {}

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "model": ("MODEL",),
                "loras": ("STRING", {"multiline": True, "default": ""}),
            },
            "optional": {
                "clip": ("CLIP",),
            },
        }

    RETURN_TYPES = ("MODEL", "CLIP")
    RETURN_NAMES = ("MODEL", "CLIP")
    FUNCTION = "run"
    CATEGORY = CATEGORY
    DESCRIPTION = "Applies the LoRAs sent by 87 Studio (one strength for model and clip)."

    def run(self, model, loras, clip=None):
        used = {}
        for name, strength in _lora_list(loras):
            if strength == 0:
                continue
            path = folder_paths.get_full_path("loras", name)
            if path is None:
                raise FileNotFoundError(f"LoRA not found: {name}")
            try:
                key = (path, os.path.getmtime(path))
            except OSError:
                raise FileNotFoundError(f"LoRA not found: {name}")
            lora = used.get(key)
            if lora is None:
                lora = self.cache.get(key)
            if lora is None:
                lora = comfy.utils.load_torch_file(path, safe_load=True)
            used[key] = lora
            model, clip = comfy.sd.load_lora_for_models(
                model, clip, lora, strength, strength if clip is not None else 0
            )
        # evict LoRAs this run did not use (and older versions of replaced files)
        self.cache = used
        return (model, clip)


SNAPREF_MAX_ANIMA = 8
SNAPREF_MAX_MOSS = 4
SNAPREF_BACKGROUNDS = ("auto", "remove", "keep")
SNAPREF_MODE_MAP = {
    "character&style": "cs",
    "character": "char",
    "style": "style",
    "cs": "cs",
    "char": "char",
}
SNAPREF_SINGLE_LABELS = {
    "cs": "Character & Style",
    "char": "Character",
    "style": "Style",
}


def _list_anima_adapters():
    try:
        names = [
            n for n in folder_paths.get_filename_list("loras")
            if "snapref" in n.lower() and "moss" not in os.path.basename(n).lower()
        ]
    except Exception:
        names = []
    return sorted(names, key=lambda n: ("fp8" in n.lower(), [-ord(c) for c in os.path.basename(n).lower()]))


def _list_moss_adapters():
    names = []
    if "snapref_moss" in folder_paths.folder_names_and_paths:
        try:
            names.extend(sorted(folder_paths.get_filename_list("snapref_moss"), reverse=True))
        except Exception:
            pass
    else:
        moss_dir = os.path.join(folder_paths.models_dir, "snapref_moss")
        if os.path.isdir(moss_dir):
            try:
                names.extend(
                    sorted(
                        (f for f in os.listdir(moss_dir) if f.lower().endswith(".safetensors")),
                        reverse=True,
                    )
                )
            except OSError:
                pass
    try:
        loras = folder_paths.get_filename_list("loras")
    except Exception:
        loras = []
    names.extend(
        "loras/" + n
        for n in sorted(loras, reverse=True)
        if "snapref" in os.path.basename(n).lower() and "moss" in os.path.basename(n).lower()
    )
    return names


def _list_snapref_adapters():
    return ["auto"] + _list_anima_adapters() + ["moss:" + m for m in _list_moss_adapters()]


def _parse_references(raw):
    """Parse Studio87Reference JSON payload; empty/disabled/invalid returns None."""
    if not isinstance(raw, str) or not raw.strip():
        return None
    try:
        data = json.loads(raw)
    except (ValueError, TypeError):
        return None
    if not isinstance(data, dict) or not data.get("enabled"):
        return None
    raw_items = data.get("items")
    if not isinstance(raw_items, list):
        return None
    items = []
    for item in raw_items:
        if not isinstance(item, dict):
            continue
        filename = item.get("filename")
        if not isinstance(filename, str) or not filename.strip():
            continue
        strength = item.get("strength", 1.0)
        if isinstance(strength, bool) or not isinstance(strength, (int, float)):
            continue
        strength = float(strength)
        if strength <= 0.0:
            continue
        mode = SNAPREF_MODE_MAP.get(str(item.get("mode", "character&style")).lower(), "cs")
        image_type = item.get("imageType", "temp")
        if image_type not in ("temp", "input", "output"):
            image_type = "temp"
        items.append({
            "filename": filename.strip(),
            "strength": strength,
            "mode": mode,
            "imageType": image_type,
        })
    if not items:
        return None
    return {
        "enabled": True,
        "backend": data.get("backend") if data.get("backend") in ("anima", "moss") else None,
        "adapter": data.get("adapter").strip() if isinstance(data.get("adapter"), str) and data.get("adapter").strip() else None,
        "fidelity": float(data.get("fidelity", 1.0)) if isinstance(data.get("fidelity", 1.0), (int, float)) else 1.0,
        "strength": float(data.get("strength", 1.0)) if isinstance(data.get("strength", 1.0), (int, float)) else 1.0,
        "twoCharacters": bool(data.get("twoCharacters", False)),
        "background": data.get("background") if data.get("background") in SNAPREF_BACKGROUNDS else "auto",
        "items": items,
    }


def _detect_snapref_backend(model, preferred=None, adapter_hint=None):
    dm = None
    try:
        dm = model.get_model_object("diffusion_model")
    except Exception:
        dm = getattr(getattr(model, "model", None), "diffusion_model", None)
    if dm is not None:
        for cls in type(dm).__mro__:
            mod = (getattr(cls, "__module__", "") or "").lower()
            name = (getattr(cls, "__name__", "") or "").lower()
            if "moss_image" in mod or "mossimage" in name:
                return "moss"
            if ".anima." in mod or name == "anima":
                return "anima"
    if preferred in ("anima", "moss"):
        return preferred
    if isinstance(adapter_hint, str) and adapter_hint.startswith("moss:"):
        return "moss"
    raise RuntimeError("SnapRef unsupported model: requires Anima or MOSS-Image")


def _resolve_ref_filepath(filename, image_type="temp"):
    annotated = f"{filename} [{image_type}]" if "[" not in filename else filename
    full = folder_paths.get_annotated_filepath(annotated)
    if not full or not os.path.isfile(full):
        raise FileNotFoundError(f"SnapRef reference image not found: {filename}")
    return annotated, full


def _load_image_and_mask(full_path):
    """Load an image into ComfyUI IMAGE [1,H,W,3] and optional MASK [1,H,W] (1=transparent)."""
    img = ImageOps.exif_transpose(Image.open(full_path))
    mask = None
    has_alpha = img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info)
    if has_alpha:
        rgba = img.convert("RGBA")
        alpha = np.asarray(rgba.split()[3], dtype=np.float32) / 255.0
        if float(alpha.min()) < 0.999:
            mask = torch.from_numpy(1.0 - alpha)[None]
        bg = Image.new("RGB", rgba.size, (255, 255, 255))
        bg.paste(rgba, mask=rgba.split()[3])
        rgb = bg
    else:
        rgb = img.convert("RGB")
    tensor = torch.from_numpy(np.asarray(rgb, dtype=np.float32) / 255.0)[None]
    return tensor, mask


class Studio87Reference:
    """Optional SnapRef (Anima / MOSS-Image) bridge for 87 Studio.

    When `references` is empty or disabled, passes `model` through untouched
    with zero adapter or encoding overhead. When enabled, delegates to the
    installed SnapRef (Anima) or SnapRef Moss custom node.
    """

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "model": ("MODEL",),
                "vae": ("VAE",),
                "adapter": (_list_snapref_adapters(), {"default": "auto"}),
                "references": ("STRING", {"multiline": True, "default": ""}),
            },
            "optional": {
                "clip": ("CLIP",),
            },
        }

    RETURN_TYPES = ("MODEL",)
    RETURN_NAMES = ("MODEL",)
    FUNCTION = "run"
    CATEGORY = CATEGORY
    DESCRIPTION = "Applies optional SnapRef (Anima / MOSS-Image) references sent by 87 Studio; passes through when empty."

    @classmethod
    def VALIDATE_INPUTS(cls, **kw):
        # Allow any adapter string so OFF / passthrough workflows never fail
        # validation before weights are installed; missing adapters fail in run().
        return True

    @classmethod
    def IS_CHANGED(cls, adapter="auto", references="", **kw):
        return f"{adapter}|{references}"

    def run(self, model, vae, adapter="auto", references="", clip=None):
        payload = _parse_references(references)
        if payload is None:
            return (model,)

        chosen_raw = payload["adapter"] or adapter
        backend = _detect_snapref_backend(model, payload["backend"], chosen_raw)

        import nodes as comfy_nodes
        mappings = getattr(comfy_nodes, "NODE_CLASS_MAPPINGS", {})

        if backend == "anima":
            snap_cls = mappings.get("SnapRefSimple")
            if snap_cls is None:
                raise RuntimeError("SnapRef node not installed: SnapRefSimple")
            if clip is None:
                raise RuntimeError("SnapRef Anima requires CLIP")
            chosen = chosen_raw
            if isinstance(chosen, str) and chosen.startswith("anima:"):
                chosen = chosen[len("anima:"):]
            if isinstance(chosen, str) and chosen.startswith("moss:"):
                raise RuntimeError(f"SnapRef adapter mismatch: {chosen}")
            if not chosen or chosen == "auto":
                avail = _list_anima_adapters()
                if not avail:
                    raise RuntimeError("SnapRef adapter not found: models/loras")
                chosen = avail[0]

            items = payload["items"][:SNAPREF_MAX_ANIMA]
            modes = [it["mode"] for it in items]
            unique_modes = list(dict.fromkeys(modes))
            if len(unique_modes) == 1:
                mode_label = SNAPREF_SINGLE_LABELS[unique_modes[0]]
                mix_roles = ""
            else:
                mode_label = "Mix"
                mix_roles = ",".join(modes)

            two_chars = bool(payload["twoCharacters"]) if mode_label != "Style" else False
            fidelity = max(0.0, min(1.0, float(payload["fidelity"])))
            resolved = [_resolve_ref_filepath(it["filename"], it["imageType"])[0] for it in items]

            kw = {
                "mix_roles": mix_roles,
                "two_characters": two_chars,
            }
            for idx in range(1, len(items)):
                kw[f"reference_{idx + 1}"] = resolved[idx]
                kw[f"strength_{idx + 1}"] = float(items[idx]["strength"])

            return snap_cls().apply(
                model=model,
                clip=clip,
                vae=vae,
                adapter=chosen,
                reference=resolved[0],
                mode=mode_label,
                strength=float(items[0]["strength"]),
                fidelity=fidelity,
                **kw,
            )

        # MOSS-Image backend
        moss_cls = mappings.get("SnapRefMossAdvanced")
        if moss_cls is None:
            raise RuntimeError("SnapRef Moss node not installed: SnapRefMossAdvanced")
        chosen = chosen_raw
        if isinstance(chosen, str) and chosen.startswith("moss:"):
            chosen = chosen[len("moss:"):]
        if isinstance(chosen, str) and chosen.startswith("anima:"):
            raise RuntimeError(f"SnapRef adapter mismatch: {chosen}")
        if not chosen or chosen == "auto":
            avail = _list_moss_adapters()
            if not avail:
                raise RuntimeError("SnapRef Moss adapter not found: models/snapref_moss")
            chosen = avail[0]

        strength = max(0.0, min(2.0, float(payload["strength"])))
        if strength <= 0.0:
            return (model,)
        fidelity = max(0.0, min(1.0, float(payload["fidelity"])))
        background = payload["background"]
        items = payload["items"][:SNAPREF_MAX_MOSS]

        kw = {}
        first_image = None
        for idx, it in enumerate(items, start=1):
            _, full_path = _resolve_ref_filepath(it["filename"], it["imageType"])
            img_t, mask_t = _load_image_and_mask(full_path)
            if idx == 1:
                first_image = img_t
            else:
                kw[f"image_{idx}"] = img_t
            if mask_t is not None:
                kw[f"mask_{idx}"] = mask_t
            kw[f"weight_{idx}"] = float(it["strength"])

        return moss_cls().apply(
            model=model,
            vae=vae,
            adapter=chosen,
            image_1=first_image,
            strength=strength,
            fidelity=fidelity,
            background=background,
            **kw,
        )


NODE_CLASS_MAPPINGS = {
    "Studio87Input": Studio87Input,
    "Studio87Output": Studio87Output,
    "Studio87Lora": Studio87Lora,
    "Studio87Reference": Studio87Reference,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "Studio87Input": "87 Studio Input",
    "Studio87Output": "87 Studio Output",
    "Studio87Lora": "87 Studio LoRA",
    "Studio87Reference": "87 Studio Reference",
}
