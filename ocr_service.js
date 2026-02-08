import fs from "fs";
import path from "path";
import { AZURE_OCR_API_KEY, AZURE_OCR_ENDPOINT } from "./api_keys.js";

/**
 * Extract text from a URL using Azure OCR
 */
export async function extractPatentNumbersFromBlobUrl(
  blobSasUrl
) {
  try {
    if (!AZURE_OCR_API_KEY || !AZURE_OCR_ENDPOINT) {
      throw new Error(
        "Missing AZURE_OCR_API_KEY or AZURE_OCR_ENDPOINT environment variable"
      );
    }

   console.log("Starting OCR processing...");

    // Step 1: Submit document URL for OCR processing
    const submitResponse = await fetch(AZURE_OCR_ENDPOINT, {
      method: "POST",
      headers: {
        "Ocp-Apim-Subscription-Key": AZURE_OCR_API_KEY,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ url: blobSasUrl }),
    });

    if (!submitResponse.ok) {
      const errorText = await submitResponse.text();
      console.error(`OCR submission error: ${errorText}`);
      throw new Error(`Failed to submit document for OCR: ${submitResponse.statusText}`);
    }

    const operationLocation = submitResponse.headers.get("operation-location");
    if (!operationLocation) {
      throw new Error("Missing operation-location header in OCR response");
    }

    // Step 2: Poll for OCR results (with retries)
    let attempts = 0;
    const maxAttempts = 30; // 30 attempts * 2 seconds = 60 seconds max
    let ocrResult = null;

    while (attempts < maxAttempts) {
      await new Promise((resolve) => setTimeout(resolve, 2000)); // Wait 2 seconds
      attempts++;

      const resultResponse = await fetch(operationLocation, {
        headers: {
          "Ocp-Apim-Subscription-Key": AZURE_OCR_API_KEY,
        },
      });

      if (!resultResponse.ok) {
        throw new Error(`Failed to fetch OCR result: ${resultResponse.statusText}`);
      }

      const data = await resultResponse.json();

      if (data.status === "succeeded") {
        ocrResult = data;
        break;
      } else if (data.status === "failed") {
        throw new Error(`OCR processing failed: ${JSON.stringify(data)}`);
      }
    }

    if (!ocrResult) {
      throw new Error("OCR processing timeout - no result after maximum attempts");
    }

    // Step 3: Extract text from OCR result
    if (!ocrResult.analyzeResult || !ocrResult.analyzeResult.readResults) {
      throw new Error("Invalid OCR result structure");
    }

    const allPages = ocrResult.analyzeResult.readResults;
    const pagesText = allPages.map((page) => {
      const linesOnThisPage = page.lines.map((line) => line.text);
      return linesOnThisPage.join("\n");
    });

    const fullText = pagesText.join("\n");

    return fullText;
  } catch (error) {
    throw error;
  }
}

/**
 * Extract text from a local file using Azure OCR (sends file as binary)
 */
export async function extractTextFromFile(filePath) {
  try {
    if (!AZURE_OCR_API_KEY || !AZURE_OCR_ENDPOINT) {
      throw new Error("Missing AZURE_OCR_API_KEY or AZURE_OCR_ENDPOINT");
    }

    if (!fs.existsSync(filePath)) {
      throw new Error(`File not found: ${filePath}`);
    }

    const fileName = path.basename(filePath);
    console.log(`  OCR processing: ${fileName}`);

    // Read file as binary
    const fileBuffer = fs.readFileSync(filePath);
    
    // Determine content type
    const ext = path.extname(filePath).toLowerCase();
    const contentTypeMap = {
      '.pdf': 'application/pdf',
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.tiff': 'image/tiff',
      '.tif': 'image/tiff',
      '.bmp': 'image/bmp'
    };
    const contentType = contentTypeMap[ext] || 'application/pdf';

    // Step 1: Submit file for OCR processing
    const submitResponse = await fetch(AZURE_OCR_ENDPOINT, {
      method: "POST",
      headers: {
        "Ocp-Apim-Subscription-Key": AZURE_OCR_API_KEY,
        "Content-Type": contentType,
      },
      body: fileBuffer,
    });

    if (!submitResponse.ok) {
      const errorText = await submitResponse.text();
      console.error(`OCR submission error: ${errorText}`);
      throw new Error(`Failed to submit document for OCR: ${submitResponse.statusText}`);
    }

    const operationLocation = submitResponse.headers.get("operation-location");
    if (!operationLocation) {
      throw new Error("Missing operation-location header in OCR response");
    }

    // Step 2: Poll for OCR results
    let attempts = 0;
    const maxAttempts = 60; // 60 attempts * 2 seconds = 120 seconds max for large PDFs
    let ocrResult = null;

    while (attempts < maxAttempts) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      attempts++;

      const resultResponse = await fetch(operationLocation, {
        headers: {
          "Ocp-Apim-Subscription-Key": AZURE_OCR_API_KEY,
        },
      });

      if (!resultResponse.ok) {
        throw new Error(`Failed to fetch OCR result: ${resultResponse.statusText}`);
      }

      const data = await resultResponse.json();

      if (data.status === "succeeded") {
        ocrResult = data;
        break;
      } else if (data.status === "failed") {
        throw new Error(`OCR processing failed: ${JSON.stringify(data)}`);
      }
      
      // Show progress for long operations
      if (attempts % 5 === 0) {
        console.log(`    Still processing... (${attempts * 2}s)`);
      }
    }

    if (!ocrResult) {
      throw new Error("OCR processing timeout - no result after maximum attempts");
    }

    // Step 3: Extract text from OCR result
    if (!ocrResult.analyzeResult || !ocrResult.analyzeResult.readResults) {
      throw new Error("Invalid OCR result structure");
    }

    const allPages = ocrResult.analyzeResult.readResults;
    const pagesText = allPages.map((page) => {
      const linesOnThisPage = page.lines.map((line) => line.text);
      return linesOnThisPage.join("\n");
    });

    const fullText = pagesText.join("\n");
    console.log(`  ✓ OCR complete (${fullText.length} chars, ${allPages.length} pages)`);

    return fullText;
  } catch (error) {
    console.error(`  ✗ OCR failed: ${error.message}`);
    throw error;
  }
}