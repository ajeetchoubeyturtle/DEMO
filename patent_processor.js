import fs from "fs";
import path from "path";
import { extractTextFromFile } from "./ocr_service.js";
import {
  BlobServiceClient,
  StorageSharedKeyCredential,
  generateBlobSASQueryParameters,
  BlobSASPermissions,
  SASProtocol
} from "@azure/storage-blob";
import dotenv from "dotenv";

// Load environment variables from ip-scraper/.env
dotenv.config({ path: "/Users/ajeetchoubey/Desktop/work/ip-scraper/.env" });

const LLM_URL = "http://20.20.20.205/v1/chat/completions";
const LLM_TIMEOUT = 300000; // 5 minutes

// ============================================================================
// AZURE BLOB CONFIGURATION
// ============================================================================

const AZURE_STORAGE_ACCOUNT = process.env.AZURE_STORAGE_ACCOUNT;
const AZURE_STORAGE_ACCOUNT_KEY = process.env.AZURE_STORAGE_ACCOUNT_KEY;
const CONTAINER_NAME = process.env.AZURE_BLOB_CONTAINER || "scrapedpatentfiles";

// Base path mapping: local path prefix -> blob path prefix
const LOCAL_BASE_PATH = "/Users/ajeetchoubey/Downloads/Documents for FER Drafting engine";
const BLOB_BASE_PATH = "Documents for FER Drafting engine";

/**
 * Generate a SAS URL for a blob
 */
function generateSasUrl(blobName, expiresInMinutes = 7 * 24 * 60, permission = "r") {
  if (!AZURE_STORAGE_ACCOUNT || !AZURE_STORAGE_ACCOUNT_KEY) {
    console.warn("⚠ Azure credentials not found, returning local path");
    return blobName;
  }

  const sharedKeyCredential = new StorageSharedKeyCredential(
    AZURE_STORAGE_ACCOUNT,
    AZURE_STORAGE_ACCOUNT_KEY
  );
  const now = new Date();
  const expires = new Date(now.getTime() + expiresInMinutes * 60 * 1000);
  const sas = generateBlobSASQueryParameters(
    {
      containerName: CONTAINER_NAME,
      blobName,
      permissions: BlobSASPermissions.parse(permission),
      startsOn: now,
      expiresOn: expires,
      protocol: SASProtocol.Https,
      contentDisposition: "attachment"
    },
    sharedKeyCredential
  ).toString();
  return `https://${AZURE_STORAGE_ACCOUNT}.blob.core.windows.net/${CONTAINER_NAME}/${blobName}?${sas}`;
}

/**
 * Convert local file path to Azure blob SAS URL
 */
function localPathToSasUrl(localPath) {
  if (!localPath) return null;
  
  // Transform: /Users/.../Documents for FER Drafting engine/202047009829/file.pdf
  // To blob:   Documents for FER Drafting engine/202047009829/file.pdf
  const blobName = localPath.replace(LOCAL_BASE_PATH + "/", BLOB_BASE_PATH + "/");
  return generateSasUrl(blobName);
}

// ============================================================================
// DOCUMENT PATTERNS (same as responseService.ts)
// ============================================================================

const CLAIMS_PATTERNS = [/claims/i, /claim/i];
const SPECIFICATION_PATTERNS = [/complete\s*specification/i, /specification/i, /description/i];
const FER_PATTERNS = [
  /\bfer\b/i, 
  /first\s*examination\s*report/i, 
  /examination\s*report/i,
  /office\s*action/i,
  /non-?final\s*rejection/i,
  /final\s*rejection/i,
  /reasons?\s*for\s*refusal/i
];

// Status detection patterns from filenames
const STATUS_PATTERNS = {
  granted: [/grant/i, /patent\s*certificate/i, /intimation\s*of\s*grant/i],
  rejected: [/rejection/i, /refused/i, /decision\s*of\s*refusal/i],
  abandoned: [/abandon/i],
  withdrawn: [/withdraw/i],
  expired: [/expir/i]
};

// Patterns to prefer (for translated versions)
const TRANSLATED_PATTERN = /translated|translation/i;
const ORIGINAL_PATTERN = /original/i;

// ============================================================================
// HELPER FUNCTIONS
// ============================================================================

/**
 * Check if filename matches any pattern
 */
function matchesPattern(fileName, patterns) {
  return patterns.some(pattern => pattern.test(fileName));
}

/**
 * Find best document matching patterns (prefers translated versions)
 */
function findDocument(files, patterns) {
  const matches = files.filter(f => matchesPattern(f, patterns));
  
  if (matches.length === 0) return null;
  if (matches.length === 1) return matches[0];
  
  // Prefer translated versions
  const translated = matches.find(f => TRANSLATED_PATTERN.test(f));
  if (translated) return translated;
  
  // Avoid original if translated exists
  const nonOriginal = matches.find(f => !ORIGINAL_PATTERN.test(f));
  if (nonOriginal) return nonOriginal;
  
  return matches[0];
}

/**
 * Detect patent status from files in folder
 */
function detectStatusFromFiles(files) {
  for (const [status, patterns] of Object.entries(STATUS_PATTERNS)) {
    for (const file of files) {
      if (matchesPattern(file, patterns)) {
        return status;
      }
    }
  }
  return "pending"; // Default
}

/**
 * Detect patent region from application number/folder name
 */
function detectRegion(appNumber) {
  const normalized = appNumber.toUpperCase().replace(/[\s\-_]/g, '');
  
  if (/^PCT/.test(normalized)) return "WIPO";
  if (/^WO/.test(normalized)) return "WIPO";
  if (/^EP/.test(normalized) || /^\d{8,9}\.\d$/.test(appNumber)) return "EP";
  if (/^US/.test(normalized) || /^\d{7,8}$/.test(normalized)) return "US";
  if (/^JP/.test(normalized) || /^\d{4}-\d{6}$/.test(appNumber)) return "JP";
  if (/^CN/.test(normalized) || /^\d{12,}[A-Z]?$/.test(normalized)) return "CN";
  if (/^KR/.test(normalized) || /^10-\d{4}-\d{7}$/.test(appNumber)) return "KR";
  if (/^\d{12}$/.test(normalized)) return "IN";
  
  // Check for patterns in the string
  if (appNumber.includes("EP")) return "EP";
  if (appNumber.includes("US")) return "US";
  if (appNumber.includes("JP")) return "JP";
  if (appNumber.includes("CN")) return "CN";
  if (appNumber.includes("KR")) return "KR";
  
  return "UNKNOWN";
}

/**
 * Call LLM with timeout
 */
async function callLLM(systemPrompt, userPrompt) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), LLM_TIMEOUT);
  
  try {
    const response = await fetch(LLM_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": "Bearer dummy-key",
      },
      signal: controller.signal,
      body: JSON.stringify({
        model: "oss120",
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt }
        ],
        max_tokens: 4000,
        temperature: 0.1
      })
    });

    clearTimeout(timeoutId);
    const result = await response.json();
    
    if (result.choices?.[0]?.message) {
      const content = result.choices[0].message.content || result.choices[0].message.reasoning_content;
      if (!content) throw new Error("LLM returned empty content");
      
      // Extract JSON from response
      const jsonMatch = content.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
      const jsonString = jsonMatch ? jsonMatch[1].trim() : content.trim();
      
      // Try to find JSON object in response
      const objectMatch = jsonString.match(/\{[\s\S]*\}/);
      if (objectMatch) {
        return JSON.parse(objectMatch[0]);
      }
      return JSON.parse(jsonString);
    }
    
    throw new Error("Invalid LLM response structure");
  } catch (error) {
    clearTimeout(timeoutId);
    if (error.name === 'AbortError') {
      throw new Error(`LLM request timed out after ${LLM_TIMEOUT/1000} seconds`);
    }
    throw error;
  }
}

/**
 * Extract metadata from Form 3 document
 */
async function extractForm3Metadata(extractedText) {
  const systemPrompt = "You are parsing an Indian Patent Form 3 (Statement and Undertaking under Section 8). Extract patent information. Return ONLY valid JSON.";
  
  const userPrompt = `Extract the following from this Form 3 document:

{
  "application_number": "string (12-digit Indian application number)",
  "application_date": "string in YYYY-MM-DD format (date filed with Indian Patent Office)",
  "applicant": "string (company/person name)",
  "title": "string or null",
  "pct_application": "string or null (PCT number like PCT/JP2018/016961)",
  "pct_filing_date": "string in YYYY-MM-DD format or null (PCT application filing date)",
  "priority_date": "string in YYYY-MM-DD format or null (earliest priority date)",
  "priority_claims": [
    {
      "country": "string (2-letter code)",
      "application_number": "string",
      "date": "string in YYYY-MM-DD or null"
    }
  ]
}

Document text:
${extractedText}

Return ONLY the JSON object.`;

  return await callLLM(systemPrompt, userPrompt);
}

/**
 * Extract metadata from FER document
 */
async function extractFerMetadata(extractedText) {
  const systemPrompt = "You are parsing a Patent Examination Report (FER/Office Action). Extract patent information. Return ONLY valid JSON.";
  
  const userPrompt = `Extract the following from this examination report:

{
  "application_number": "string",
  "application_date": "string in YYYY-MM-DD format or null",
  "publication_date": "string in YYYY-MM-DD format or null",
  "title": "string or null",
  "applicant": "string or null"
}

Document text:
${extractedText}

Return ONLY the JSON object.`;

  return await callLLM(systemPrompt, userPrompt);
}

/**
 * Extract metadata from International Search Report (ISR)
 */
async function extractISRMetadata(extractedText) {
  const systemPrompt = "You are parsing a PCT International Search Report (ISR) document. Extract key information about the search results. Return ONLY valid JSON.";
  
  const userPrompt = `Extract the following from this International Search Report:

{
  "date": "string in YYYY-MM-DD format or null (date the ISR was completed/mailed)",
  "cited_documents": [
    {
      "type": "patent",
      "application_number": "string (patent/publication number)",
      "country": "string (2-letter country code)",
      "relevance_category": "string (X, Y, A, P, etc.)"
    }
  ],
  "opinion": "string: 'positive' if novelty/inventive step satisfied, 'negative' if not, 'mixed' if partially",
  "examiner_comments": "string or null (brief summary of examiner's opinion on patentability)"
}

Notes:
- For cited_documents, extract patent numbers mentioned in the search report
- opinion should be based on boxes checked or examiner's conclusion
- If no clear opinion, use null

Document text:
${extractedText}

Return ONLY the JSON object.`;

  return await callLLM(systemPrompt, userPrompt);
}

/**
 * Build NonPatentApplication document object (matches Pydantic model)
 * Now generates Azure SAS URLs instead of local paths
 */
function buildDocumentObject(filePath, documentLanguage = null) {
  if (!filePath) return null;
  
  return {
    type: "non_patent",
    document_type: path.extname(filePath).replace('.', '').toLowerCase() || "pdf",
    document_path: localPathToSasUrl(filePath),
    document_language: documentLanguage
  };
}

/**
 * Get all files recursively from a folder (for status detection)
 */
function getAllFiles(folderPath) {
  const files = [];
  const entries = fs.readdirSync(folderPath, { withFileTypes: true });
  
  for (const entry of entries) {
    if (entry.isFile()) {
      files.push(entry.name);
    } else if (entry.isDirectory()) {
      // Include subfolder files for status detection
      const subFiles = fs.readdirSync(path.join(folderPath, entry.name));
      files.push(...subFiles);
    }
  }
  return files;
}

// ============================================================================
// FAMILY DOCUMENT PROCESSING
// ============================================================================

/**
 * Detect country from folder name
 */
function detectCountryFromFolderName(folderName) {
  // Common patterns: JP2017-089372, EP18792154.9, US20160146900A1, CN111133208A, KR10-2020-7005402
  const fn = folderName.toUpperCase();
  
  if (fn.startsWith("JP")) return "JP";
  if (fn.startsWith("EP")) return "EP";
  if (fn.startsWith("US")) return "US";
  if (fn.startsWith("CN")) return "CN";
  if (fn.startsWith("KR")) return "KR";
  if (fn.startsWith("PCT") || fn.startsWith("WO")) return "WO";
  if (fn.startsWith("AU")) return "AU";
  if (fn.startsWith("CA")) return "CA";
  if (fn.startsWith("GB")) return "GB";
  if (fn.startsWith("DE")) return "DE";
  if (fn.startsWith("FR")) return "FR";
  
  // Check for country code patterns like "10-2020-7005402" (KR style)
  if (/^\d{2}-\d{4}-\d+$/.test(fn)) return "KR";
  
  return null;
}

/**
 * Check if folder name matches any priority claim
 */
function isPriorityDocument(folderName, priorityClaims) {
  if (!priorityClaims || !Array.isArray(priorityClaims)) return false;
  
  const normalizedFolder = folderName.replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
  
  for (const claim of priorityClaims) {
    if (claim.application_number) {
      const normalizedClaim = claim.application_number.replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
      // Check for partial match (folder might have extra prefix/suffix)
      if (normalizedFolder.includes(normalizedClaim) || normalizedClaim.includes(normalizedFolder)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Check if folder represents a PCT application
 */
function isPCTApplication(folderName) {
  const fn = folderName.toUpperCase();
  return fn.startsWith("PCT") || fn.startsWith("WO") || fn.includes("PCT/");
}

/**
 * Process a family member folder and extract documents
 */
function processFamilyFolder(folderPath, folderName) {
  const files = fs.readdirSync(folderPath);
  const country = detectCountryFromFolderName(folderName);
  
  // Find key documents
  const claimsFile = findDocument(files, CLAIMS_PATTERNS);
  const specFile = findDocument(files, SPECIFICATION_PATTERNS);
  const ferFile = findDocument(files, FER_PATTERNS);
  
  // Detect status from files
  const status = detectStatusFromFiles(files);
  
  return {
    type: "patent",
    application_number: folderName,
    status: status,
    patent_number: null,
    priority_date: null,
    filing_date: null,
    application_date: null,
    publication_date: null,
    grant_date: null,
    country: country,
    document_language: country === "JP" || country === "CN" || country === "KR" ? null : "EN",
    title: null,
    applicant: null,
    technology_domain: null,
    claims_document: claimsFile ? buildDocumentObject(path.join(folderPath, claimsFile)) : null,
    specification_document: specFile ? buildDocumentObject(path.join(folderPath, specFile)) : null,
    family_documents: null, // Family members don't have nested family_documents
    fer_document: ferFile ? buildDocumentObject(path.join(folderPath, ferFile)) : null
  };
}

// PCT-specific document patterns
const PCT_PUBLISHED_PATTERNS = [/published\s*international\s*application/i];
const PCT_SPECIFICATION_PATTERNS = [
  /application\s*body/i, 
  /complete\s*specification/i, 
  /specification/i, 
  /description/i
];
const PCT_ISR_PATTERNS = [/international\s*search\s*report/i, /\bisr\b/i];
const PCT_WRITTEN_OPINION_PATTERNS = [/written\s*opinion/i, /wo\s*isa/i];

/**
 * Process PCT application folder (async for ISR extraction)
 * Returns PCTApplication which extends NonPatentApplication
 */
async function processPCTFolder(folderPath, folderName, form3Data) {
  const files = fs.readdirSync(folderPath);
  
  // Find the main PCT document (Published International Application)
  const publishedFile = findDocument(files, PCT_PUBLISHED_PATTERNS);
  // Find specification document (Application Body)
  const specFile = findDocument(files, PCT_SPECIFICATION_PATTERNS);
  // Find ISR document (prefer English translation)
  const isrFile = findDocument(files, PCT_ISR_PATTERNS);
  
  // Build ISR object - extract metadata if ISR found
  let internationalSearchReport = null;
  if (isrFile) {
    console.log(`    Extracting ISR metadata from: ${isrFile}`);
    try {
      const isrPath = path.join(folderPath, isrFile);
      const isrText = await extractTextFromFile(isrPath);
      const isrData = await extractISRMetadata(isrText);
      
      // Build cited_documents as PatentApplication objects (simplified)
      let citedDocuments = null;
      if (isrData.cited_documents && Array.isArray(isrData.cited_documents)) {
        citedDocuments = isrData.cited_documents.map(doc => ({
          type: "patent",
          application_number: doc.application_number || null,
          status: null,
          patent_number: null,
          priority_date: null,
          filing_date: null,
          application_date: null,
          publication_date: null,
          grant_date: null,
          country: doc.country || null,
          document_language: null,
          title: null,
          applicant: null,
          technology_domain: null,
          claims_document: null,
          specification_document: null,
          family_documents: null,
          fer_document: null
        }));
      }
      
      internationalSearchReport = {
        date: isrData.date || null,
        cited_documents: citedDocuments,
        opinion: isrData.opinion || null,
        examiner_comments: isrData.examiner_comments || null
      };
      console.log(`    ✓ ISR metadata extracted`);
    } catch (error) {
      console.error(`    ✗ ISR extraction failed: ${error.message}`);
      internationalSearchReport = {
        date: null,
        cited_documents: null,
        opinion: null,
        examiner_comments: null
      };
    }
  }
  
  // PCTApplication extends NonPatentApplication, so it has:
  // type, document_type, document_path, document_language (inherited)
  // specification_document, international_search_report (PCT-specific)
  return {
    type: "non_patent",
    document_type: publishedFile ? path.extname(publishedFile).replace('.', '').toLowerCase() : "pdf",
    document_path: publishedFile ? localPathToSasUrl(path.join(folderPath, publishedFile)) : null,
    document_language: null,
    specification_document: specFile ? buildDocumentObject(path.join(folderPath, specFile)) : null,
    international_search_report: internationalSearchReport
  };
}

// ============================================================================
// MAIN PROCESSOR
// ============================================================================

export async function processPatentFolder(rootFolderPath) {
  console.log("\n" + "=".repeat(70));
  console.log("PATENT FOLDER PROCESSOR");
  console.log("=".repeat(70));
  console.log(`\nProcessing: ${rootFolderPath}\n`);

  const rootName = path.basename(rootFolderPath);
  const entries = fs.readdirSync(rootFolderPath, { withFileTypes: true });
  
  // Separate files and folders
  const files = entries.filter(e => e.isFile()).map(e => e.name);
  const folders = entries.filter(e => e.isDirectory()).map(e => e.name);
  
  console.log(`Found ${files.length} files and ${folders.length} folders in root\n`);

  // Get all files including from main subfolder for status detection
  let allFilesForStatus = [...files];
  if (folders.includes(rootName)) {
    const mainFolderFiles = fs.readdirSync(path.join(rootFolderPath, rootName));
    allFilesForStatus.push(...mainFolderFiles);
  }

  // Detect status from filenames
  const detectedStatus = detectStatusFromFiles(allFilesForStatus);
  console.log(`Detected status: ${detectedStatus}\n`);

  // Step 1: Find FER and Form3 in root
  const ferFile = findDocument(files, FER_PATTERNS);
  const form3File = files.find(f => /form\s*3/i.test(f));
  
  console.log(`FER file: ${ferFile || 'NOT FOUND'}`);
  console.log(`Form 3 file: ${form3File || 'NOT FOUND'}\n`);

  // Step 2: OCR and extract metadata from Form 3
  let form3Data = {};
  if (form3File) {
    console.log("Processing Form 3 with OCR + LLM...");
    try {
      const form3Path = path.join(rootFolderPath, form3File);
      const form3Text = await extractTextFromFile(form3Path);
      form3Data = await extractForm3Metadata(form3Text);
      console.log("✓ Form 3 metadata extracted\n");
    } catch (error) {
      console.error(`✗ Form 3 processing failed: ${error.message}\n`);
    }
  }

  // Step 3: OCR and extract metadata from FER
  let ferData = {};
  if (ferFile) {
    console.log("Processing FER with OCR + LLM...");
    try {
      const ferPath = path.join(rootFolderPath, ferFile);
      const ferText = await extractTextFromFile(ferPath);
      ferData = await extractFerMetadata(ferText);
      console.log("✓ FER metadata extracted\n");
    } catch (error) {
      console.error(`✗ FER processing failed: ${error.message}\n`);
    }
  }

  // Step 4: Process main Indian application folder (same name as root)
  let mainAppDocs = {
    claims_document: null,
    specification_document: null,
    fer_document: ferFile ? buildDocumentObject(path.join(rootFolderPath, ferFile)) : null
  };
  
  if (folders.includes(rootName)) {
    console.log(`Processing main application folder: ${rootName}/`);
    const mainFolderPath = path.join(rootFolderPath, rootName);
    const mainFiles = fs.readdirSync(mainFolderPath);
    
    const claimsFile = findDocument(mainFiles, CLAIMS_PATTERNS);
    const specFile = findDocument(mainFiles, SPECIFICATION_PATTERNS);
    const ferFileMain = findDocument(mainFiles, FER_PATTERNS);
    
    mainAppDocs = {
      claims_document: claimsFile ? buildDocumentObject(path.join(mainFolderPath, claimsFile)) : null,
      specification_document: specFile ? buildDocumentObject(path.join(mainFolderPath, specFile)) : null,
      fer_document: ferFileMain 
        ? buildDocumentObject(path.join(mainFolderPath, ferFileMain)) 
        : mainAppDocs.fer_document
    };
    console.log(`  Claims: ${claimsFile || 'NOT FOUND'}`);
    console.log(`  Specification: ${specFile || 'NOT FOUND'}`);
    console.log(`  FER: ${ferFileMain || ferFile || 'NOT FOUND'}\n`);
  }

  // Step 5: Process family member folders
  console.log("Processing family documents...\n");
  
  const familyFolders = folders.filter(f => f !== rootName); // Exclude main application folder
  const priorityDocuments = [];
  const foreignCounterparts = [];
  let pctApplication = null;
  
  for (const folder of familyFolders) {
    const folderPath = path.join(rootFolderPath, folder);
    
    // Check if it's a PCT application
    if (isPCTApplication(folder)) {
      console.log(`  [PCT] ${folder}`);
      pctApplication = await processPCTFolder(folderPath, folder, form3Data);
      continue;
    }
    
    // Check if it matches priority claims from Form3
    if (isPriorityDocument(folder, form3Data?.priority_claims)) {
      console.log(`  [PRIORITY] ${folder}`);
      const doc = processFamilyFolder(folderPath, folder);
      priorityDocuments.push(doc);
      continue;
    }
    
    // Everything else is a foreign counterpart
    console.log(`  [COUNTERPART] ${folder}`);
    const doc = processFamilyFolder(folderPath, folder);
    foreignCounterparts.push(doc);
  }
  
  console.log(`\n  Found: ${priorityDocuments.length} priority docs, ${pctApplication ? 1 : 0} PCT, ${foreignCounterparts.length} counterparts\n`);

  // Step 6: Build final response (matches Pydantic model exactly)
  const response = {
    type: "patent",
    application_number: form3Data.application_number || rootName,
    status: detectedStatus,
    patent_number: null,
    priority_date: form3Data.priority_date || null,
    filing_date: form3Data.pct_filing_date || null, // PCT application date
    application_date: form3Data.application_date || ferData.application_date || null, // Indian filing date
    publication_date: ferData.publication_date || null,
    grant_date: null,
    country: "IN",
    document_language: "EN",
    title: form3Data.title || ferData.title || null,
    applicant: form3Data.applicant || ferData.applicant || null,
    technology_domain: null,
    claims_document: mainAppDocs.claims_document,
    specification_document: mainAppDocs.specification_document,
    family_documents: {
      priority_documents: priorityDocuments.length > 0 ? priorityDocuments : null,
      pct_application: pctApplication,
      foreign_counterparts: foreignCounterparts.length > 0 ? foreignCounterparts : null
    },
    fer_document: mainAppDocs.fer_document
  };

  // Step 7: Save to file
  const outputPath = path.join(rootFolderPath, `${rootName}_response.json`);
  fs.writeFileSync(outputPath, JSON.stringify(response, null, 2));
  
  console.log(`\n${"=".repeat(70)}`);
  console.log(`✓ Output saved to: ${outputPath}`);
  console.log(`${"=".repeat(70)}\n`);

  return response;
}

// ============================================================================
// CLI
// ============================================================================

const args = process.argv.slice(2);
if (args.length > 0) {
  const folderPath = args[0];
  
  if (!fs.existsSync(folderPath)) {
    console.error(`Error: Folder not found: ${folderPath}`);
    process.exit(1);
  }
  
  processPatentFolder(folderPath)
    .then(result => {
      console.log("SUMMARY:");
      console.log(`  Application: ${result.application_number}`);
      console.log(`  Status: ${result.status}`);
      console.log(`  Title: ${result.title || 'N/A'}`);
      console.log(`  Applicant: ${result.applicant || 'N/A'}`);
      console.log(`  Priority Date: ${result.priority_date || 'N/A'}`);
      console.log(`  Filing Date (PCT): ${result.filing_date || 'N/A'}`);
      console.log(`  Application Date (IN): ${result.application_date || 'N/A'}`);
      console.log(`  Priority Documents: ${result.family_documents?.priority_documents?.length || 0}`);
      console.log(`  PCT Application: ${result.family_documents?.pct_application ? 'Yes' : 'No'}`);
      console.log(`  Foreign Counterparts: ${result.family_documents?.foreign_counterparts?.length || 0}`);
    })
    .catch(err => {
      console.error("Fatal error:", err);
      process.exit(1);
    });
}
