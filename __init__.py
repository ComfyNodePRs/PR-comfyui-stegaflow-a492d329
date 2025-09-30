from __future__ import annotations

import os
import json
import numpy as np
from PIL import Image, ImageOps
from PIL.PngImagePlugin import PngInfo
from typing_extensions import override

import folder_paths
from comfy.cli_args import args
from comfy_api.latest import ComfyExtension, io, ui


def encode_data_in_pixels(img_array: np.ndarray, data: str) -> np.ndarray:
    """
    Encode data into image pixels using steganography.
    Uses the lowest bit of R, G, B channels in a clockwise spiral pattern.

    Args:
        img_array: Image array (H, W, 3) with values 0-255
        data: String data to encode (will be prefixed with "ComfyUI\0")

    Returns:
        Modified image array with data encoded in LSBs
    """
    # Prefix data with magic string
    magic = "ComfyUI\0"
    full_data = magic + data

    # Convert to bytes
    data_bytes = full_data.encode('utf-8')

    # Convert bytes to bits
    bits = []
    for byte in data_bytes:
        for i in range(7, -1, -1):
            bits.append((byte >> i) & 1)

    # Get image dimensions
    height, width = img_array.shape[:2]

    # Generate clockwise spiral coordinates
    coords = []
    top, bottom, left, right = 0, height - 1, 0, width - 1

    while top <= bottom and left <= right:
        # Top row (left to right)
        for x in range(left, right + 1):
            coords.append((top, x))
        top += 1

        # Right column (top to bottom)
        for y in range(top, bottom + 1):
            coords.append((y, right))
        right -= 1

        # Bottom row (right to left)
        if top <= bottom:
            for x in range(right, left - 1, -1):
                coords.append((bottom, x))
            bottom -= 1

        # Left column (bottom to top)
        if left <= right:
            for y in range(bottom, top - 1, -1):
                coords.append((y, left))
            left += 1

    # Check if we have enough pixels
    bits_needed = len(bits)
    pixels_needed = (bits_needed + 2) // 3  # 3 bits per pixel (R, G, B)

    if pixels_needed > len(coords):
        raise ValueError(f"Image too small to encode data. Need {pixels_needed} pixels, have {len(coords)}")

    # Make a copy of the image array
    modified = img_array.copy()

    # Encode bits into pixels
    bit_idx = 0
    for y, x in coords:
        if bit_idx >= len(bits):
            break

        # Modify R channel
        if bit_idx < len(bits):
            modified[y, x, 0] = (modified[y, x, 0] & 0xFE) | bits[bit_idx]
            bit_idx += 1

        # Modify G channel
        if bit_idx < len(bits):
            modified[y, x, 1] = (modified[y, x, 1] & 0xFE) | bits[bit_idx]
            bit_idx += 1

        # Modify B channel
        if bit_idx < len(bits):
            modified[y, x, 2] = (modified[y, x, 2] & 0xFE) | bits[bit_idx]
            bit_idx += 1

    return modified


class SaveImageStegaflow(io.ComfyNode):
    """
    Save images with workflow data embedded in pixels using steganography.
    """

    @classmethod
    def define_schema(cls) -> io.Schema:
        return io.Schema(
            node_id="SaveImageStegaflow",
            display_name="Save Image (Stegaflow)",
            category="image",
            description="Saves images with workflow data embedded in pixels using steganography, in addition to optional PNG metadata.",
            inputs=[
                io.Image.Input("images", tooltip="The images to save."),
                io.String.Input(
                    "filename_prefix",
                    default="ComfyUI",
                    tooltip="The prefix for the file to save. This may include formatting information such as %date:yyyy-MM-dd% or %Empty Latent Image.width% to include values from nodes."
                ),
                io.Boolean.Input(
                    "embed_in_pixels",
                    default=True,
                    tooltip="Embed workflow data in image pixels using steganography (LSB encoding)."
                ),
                io.Boolean.Input(
                    "embed_in_metadata",
                    default=True,
                    tooltip="Embed workflow data in PNG metadata (standard method)."
                ),
            ],
            outputs=[],
            hidden=[io.Hidden.prompt, io.Hidden.extra_pnginfo],
            is_output_node=True,
        )

    @classmethod
    def execute(
        cls,
        images,
        filename_prefix: str = "ComfyUI",
        embed_in_pixels: bool = True,
        embed_in_metadata: bool = True
    ) -> io.NodeOutput:
        """
        Save images with optional steganography and metadata encoding.
        """
        output_dir = folder_paths.get_output_directory()
        full_output_folder, filename, counter, subfolder, filename_prefix = folder_paths.get_save_image_path(
            filename_prefix, output_dir, images[0].shape[1], images[0].shape[0]
        )

        results = []

        for batch_number, image in enumerate(images):
            # Convert to numpy array
            i = 255. * image.cpu().numpy()
            img_array = np.clip(i, 0, 255).astype(np.uint8)

            # Encode workflow data in pixels if requested
            if embed_in_pixels and cls.hidden.extra_pnginfo is not None:
                workflow_data = cls.hidden.extra_pnginfo.get('workflow')
                if workflow_data is not None:
                    workflow_json = json.dumps(workflow_data)
                    try:
                        img_array = encode_data_in_pixels(img_array, workflow_json)
                    except ValueError as e:
                        print(f"Warning: Could not encode workflow in pixels: {e}")

            # Create PIL image from modified array
            img = Image.fromarray(img_array)

            # Prepare metadata
            metadata = None
            if embed_in_metadata and not args.disable_metadata:
                metadata = PngInfo()
                if cls.hidden.prompt is not None:
                    metadata.add_text("prompt", json.dumps(cls.hidden.prompt))
                if cls.hidden.extra_pnginfo is not None:
                    for key in cls.hidden.extra_pnginfo:
                        metadata.add_text(key, json.dumps(cls.hidden.extra_pnginfo[key]))

            # Save image
            filename_with_batch_num = filename.replace("%batch_num%", str(batch_number))
            file = f"{filename_with_batch_num}_{counter:05}_.png"
            img.save(os.path.join(full_output_folder, file), pnginfo=metadata, compress_level=4)

            results.append(ui.SavedResult(file, subfolder, io.FolderType.output))
            counter += 1

        return io.NodeOutput(ui=ui.SavedImages(results))


class StegaflowExtension(ComfyExtension):
    @override
    async def get_node_list(self) -> list[type[io.ComfyNode]]:
        return [
            SaveImageStegaflow,
        ]


async def comfy_entrypoint() -> StegaflowExtension:
    return StegaflowExtension()