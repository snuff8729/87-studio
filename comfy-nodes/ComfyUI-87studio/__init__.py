"""87 Studio node pack for ComfyUI.

Studio87Input / Studio87Output / Studio87Lora / Studio87Reference let 87 Studio
run a saved ComfyUI workflow, and the web extension (./web) records the runnable
form of the workflow in `extra.studio87` every time the workflow is saved.
"""

from .nodes import NODE_CLASS_MAPPINGS, NODE_DISPLAY_NAME_MAPPINGS

__version__ = "3"
WEB_DIRECTORY = "./web"

__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS", "WEB_DIRECTORY", "__version__"]
