import json
import os

import numpy as np
from PIL import Image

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


NODE_CLASS_MAPPINGS = {
    "Studio87Input": Studio87Input,
    "Studio87Output": Studio87Output,
    "Studio87Lora": Studio87Lora,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "Studio87Input": "87 Studio Input",
    "Studio87Output": "87 Studio Output",
    "Studio87Lora": "87 Studio LoRA",
}
