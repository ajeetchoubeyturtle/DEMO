import { extractPatentNumbersFromBlobUrl } from "./ocr_service.js";

const LLM_URL = "";
const LLM_TIMEOUT = 120000; // 2 minutes

async function callLLMForStructuredData(extractedText) {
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
          {
            role: "system",
            content: "You are a patent document parser. Extract information from the given US Non-final rejection documents and return ONLY valid JSON which is equivalent to FER (First Examination Report) document of indian patent application."
          },
          {
            role: "user",
            content: `Extract the following information from this Form 3 patent document and return as JSON:
- application_date
- application_number
- applicant_name
- title
- status of application
- country
- applicant
- grant date
- filing date
- priority date
- PCT application
- technology domain
- document language
- priority_claims (array of objects with country, application_number, date)
- foreign_applications (array of objects with country, application_number, patent_number, application_date, status, publication_number, publication_date)
- submission_date

Document text:
${extractedText}

Return ONLY the JSON object, no other text.`
          }
        ],
        max_tokens: 4000,
        temperature: 0.1
      })
    });

    clearTimeout(timeoutId);
    const result = await response.json();
    
    if (result.choices?.[0]?.message) {
      const content = result.choices[0].message.content || result.choices[0].message.reasoning_content;
      
      if (!content) {
        throw new Error("LLM returned empty content");
      }
      
      // Parse JSON from response (handle markdown code blocks)
      const jsonMatch = content.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
      const jsonString = jsonMatch ? jsonMatch[1].trim() : content.trim();
      return JSON.parse(jsonString);
    }
    
    throw new Error("Invalid LLM response structure");
  } catch (error) {
    console.error("Error calling LLM:", error.message);
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function processPatentDocument(documentUrl) {
  console.log("Processing Patent Document\n" + "=".repeat(60));

  try {
    console.log("Extracting text using Azure OCR...");
    const extractedText = await extractPatentNumbersFromBlobUrl(documentUrl);
    console.log(`✓ Text extracted (${extractedText.length} characters)\n`);

    console.log("Parsing document with LLM...");
    const structuredData = await callLLMForStructuredData(extractedText);
    console.log("✓ Document parsed\n");

    console.log("STRUCTURED DATA:");
    console.log(JSON.stringify(structuredData, null, 2));

    return structuredData;
  } catch (error) {
    console.error("❌ Error:", error.message);
    throw error;
  }
}

// Example: Process a Form 3 patent document
const patentDocumentUrl = "https://drive.google.com/uc?export=download&id=152H_7kMz999mB6ZS_ojtToo8TmM1AdQL";

processPatentDocument(patentDocumentUrl)
  .then(() => console.log("\n✓ Complete"))
  .catch((err) => console.error("\n❌ Fatal error:", err));
