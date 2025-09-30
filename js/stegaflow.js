import { app } from "/scripts/app.js";

/**
 * Decode data from image pixels using steganography.
 * Extracts bits from the lowest bit of R, G, B channels in a clockwise spiral pattern.
 *
 * @param {ImageData} imageData - Canvas ImageData object
 * @returns {string|null} - Decoded data if magic string found, null otherwise
 */
function decodeDataFromPixels(imageData) {
    const { width, height, data } = imageData;

    // Generate clockwise spiral coordinates
    const coords = [];
    let top = 0, bottom = height - 1, left = 0, right = width - 1;

    while (top <= bottom && left <= right) {
        // Top row (left to right)
        for (let x = left; x <= right; x++) {
            coords.push([top, x]);
        }
        top++;

        // Right column (top to bottom)
        for (let y = top; y <= bottom; y++) {
            coords.push([y, right]);
        }
        right--;

        // Bottom row (right to left)
        if (top <= bottom) {
            for (let x = right; x >= left; x--) {
                coords.push([bottom, x]);
            }
            bottom--;
        }

        // Left column (bottom to top)
        if (left <= right) {
            for (let y = bottom; y >= top; y--) {
                coords.push([y, left]);
            }
            left++;
        }
    }

    // Extract bits from pixels
    const bits = [];

    for (const [y, x] of coords) {
        const idx = (y * width + x) * 4; // 4 bytes per pixel (RGBA)

        // Extract LSB from R, G, B channels
        bits.push(data[idx] & 1);     // R
        bits.push(data[idx + 1] & 1); // G
        bits.push(data[idx + 2] & 1); // B

        // Stop if we have enough bits to check the magic string
        // Magic string "ComfyUI\0" = 8 bytes = 64 bits
        // We'll read more to be safe, but check periodically
        if (bits.length >= 64) {
            // Convert first 64 bits to bytes and check for magic string
            const magicBytes = [];
            for (let i = 0; i < 64; i += 8) {
                let byte = 0;
                for (let j = 0; j < 8; j++) {
                    byte = (byte << 1) | bits[i + j];
                }
                magicBytes.push(byte);
            }
            const magicString = String.fromCharCode(...magicBytes);

            if (!magicString.startsWith("ComfyUI\0")) {
                // No magic string found, no steganography data
                return null;
            }

            // Magic string found, continue reading until we have valid JSON
            // We'll read up to a reasonable limit
            const maxBits = Math.min(coords.length * 3, 10000000); // ~1.25MB limit
            if (bits.length >= maxBits) {
                break;
            }
        }
    }

    // Check if we found the magic string at all
    if (bits.length < 64) {
        return null;
    }

    // Convert first 64 bits to check magic string
    const magicBytes = [];
    for (let i = 0; i < 64; i += 8) {
        let byte = 0;
        for (let j = 0; j < 8; j++) {
            byte = (byte << 1) | bits[i + j];
        }
        magicBytes.push(byte);
    }
    const magicString = String.fromCharCode(...magicBytes);

    if (!magicString.startsWith("ComfyUI\0")) {
        return null;
    }

    // Magic string found! Decode the rest of the data
    const dataBytes = [];
    for (let i = 64; i < bits.length; i += 8) {
        if (i + 8 > bits.length) break;

        let byte = 0;
        for (let j = 0; j < 8; j++) {
            byte = (byte << 1) | bits[i + j];
        }
        dataBytes.push(byte);
    }

    // Convert bytes to string
    try {
        const decoder = new TextDecoder('utf-8');
        const uint8Array = new Uint8Array(dataBytes);
        const dataString = decoder.decode(uint8Array);

        // Try to find valid JSON
        // JSON should start with { or [
        const jsonStart = dataString.search(/[{\[]/);
        if (jsonStart === -1) {
            return null;
        }

        // Try to parse JSON - we'll look for a valid closing brace
        let jsonString = dataString.slice(jsonStart);

        // Try to parse as-is first
        try {
            JSON.parse(jsonString);
            return jsonString;
        } catch (e) {
            // If that fails, try to find the matching closing brace
            // This is a simple heuristic - count braces
            let braceCount = 0;
            let inString = false;
            let escapeNext = false;
            let endIndex = -1;

            for (let i = 0; i < jsonString.length; i++) {
                const char = jsonString[i];

                if (escapeNext) {
                    escapeNext = false;
                    continue;
                }

                if (char === '\\') {
                    escapeNext = true;
                    continue;
                }

                if (char === '"' && !inString) {
                    inString = true;
                    continue;
                }

                if (char === '"' && inString) {
                    inString = false;
                    continue;
                }

                if (inString) continue;

                if (char === '{' || char === '[') {
                    braceCount++;
                } else if (char === '}' || char === ']') {
                    braceCount--;
                    if (braceCount === 0) {
                        endIndex = i + 1;
                        break;
                    }
                }
            }

            if (endIndex > 0) {
                jsonString = jsonString.slice(0, endIndex);
                try {
                    JSON.parse(jsonString);
                    return jsonString;
                } catch (e) {
                    console.warn("Failed to parse extracted JSON:", e);
                    return null;
                }
            }
        }
    } catch (e) {
        console.warn("Failed to decode steganography data:", e);
        return null;
    }

    return null;
}

/**
 * Load image and check for steganography data
 *
 * @param {File} file - Image file to check
 * @returns {Promise<string|null>} - Workflow JSON if found, null otherwise
 */
async function checkImageForSteganography(file) {
    return new Promise((resolve) => {
        const img = new Image();
        const url = URL.createObjectURL(file);

        img.onload = () => {
            // Create canvas to read pixel data
            const canvas = document.createElement('canvas');
            canvas.width = img.width;
            canvas.height = img.height;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(img, 0, 0);

            // Get image data
            const imageData = ctx.getImageData(0, 0, img.width, img.height);

            // Try to decode steganography data
            const workflowJson = decodeDataFromPixels(imageData);

            // Clean up
            URL.revokeObjectURL(url);

            resolve(workflowJson);
        };

        img.onerror = () => {
            URL.revokeObjectURL(url);
            resolve(null);
        };

        img.src = url;
    });
}

// Store original handleFile function
const originalHandleFile = app.handleFile.bind(app);

// Register extension
app.registerExtension({
    name: "Comfy.Stegaflow",

    async setup() {
        // Override handleFile to check for steganography
        app.handleFile = async function(file) {
            // Only process PNG files
            if (file.type === 'image/png') {
                // Check for steganography data
                const workflowJson = await checkImageForSteganography(file);

                if (workflowJson) {
                    try {
                        const workflow = JSON.parse(workflowJson);
                        // Remove extension from filename for display
                        const fileName = file.name.replace(/\.[^/.]+$/, "");
                        await app.loadGraphData(workflow, true, true, fileName);
                        return;
                    } catch (e) {
                        console.warn("[Stegaflow] Failed to load workflow from steganography:", e);
                        // Fall through to original handler
                    }
                }
            }

            // Fall back to original handler
            return originalHandleFile(file);
        };
    },
});