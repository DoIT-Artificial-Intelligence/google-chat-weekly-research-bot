function runWeeklyReport() {
  // --- Automatic Log Masking Setup ---
  const originalConsoleLog = console.log;
  console.log = function (/** @type {any[]} */ ...args) {
      const maskedArgs = args.map((arg) => maskApiKey(arg));
      originalConsoleLog.apply(console, maskedArgs);
  };
  const originalConsoleError = console.error;
  console.error = function (/** @type {any[]} */ ...args) {
      const maskedArgs = args.map((arg) => maskApiKey(arg));
      originalConsoleError.apply(console, maskedArgs);
  };
  const originalConsoleWarn = console.warn;
  console.warn = function (/** @type {any[]} */ ...args) {
      const maskedArgs = args.map((arg) => maskApiKey(arg));
      originalConsoleWarn.apply(console, maskedArgs);
  };
  const originalConsoleInfo = console.info;
  console.info = function (/** @type {any[]} */ ...args) {
      const maskedArgs = args.map((arg) => maskApiKey(arg));
      originalConsoleInfo.apply(console, maskedArgs);
  };

  // --- Configuration ---
  const modelId = "gemini-3-flash-preview"; 
  const toolsDesc = "googleSearch, urlContext";

  // --- 1. Calculate Dates ---
  const startDate = getDateMinusDays(8); // Today - 8 days
  const endDate = getDateMinusDays(1);   // Today - 1 day

  console.log(`📅 Generating report for: ${startDate} to ${endDate}`);

  // --- 2. Build Prompt ---
  const dynamicPrompt = `Return three articles and their citations for the latest in permitting and licensing in the public sector from ${startDate} - ${endDate}.
The articles should be very specific to the federal government, a state government or a city government. Avoid articles that talk in large terms about the importance of modernization permitting and licensing and instead research articles where an entity has improved their permitting and licensing.`;

  // --- 3. Call Gemini API ---
  console.log("▶️ Calling Gemini...");
  const geminiResponse = callGeminiAPI(dynamicPrompt, modelId);

  // --- 4. Post to Google Chat ---
  if (geminiResponse && !geminiResponse.startsWith("Error") && !geminiResponse.startsWith("API Failed")) {
    console.log("▶️ Posting to Google Chat...");
    
    postToGoogleChat(modelId, toolsDesc, dynamicPrompt, geminiResponse);
    
    console.log("✅ Done.");
  } else {
    console.error("❌ Skipped Chat post due to Gemini error:", geminiResponse);
  }
}

/**
 * Sends a Cards V2 message to the Google Chat Webhook using split widgets for perfect spacing
 */
function postToGoogleChat(modelId, toolsDesc, prompt, geminiResponse) {
  const scriptProperties = PropertiesService.getScriptProperties();
  const webhookUrl = scriptProperties.getProperty('WEBHOOK_URL');

  // Build a Cards V2 payload using our layout helper
  const payload = {
    "cardsV2": [
      {
        "cardId": "gemini-weekly-report",
        "card": {
          "header": {
            "title": "Weekly Permitting & Licensing Report",
            "subtitle": `Model: ${modelId} | Tools: ${toolsDesc}`
          },
          "sections": [
            {
              "header": "Prompt",
              "widgets": buildMarkdownWidgets(prompt)
            },
            {
              "header": "Gemini Response",
              "widgets": buildMarkdownWidgets(geminiResponse)
            }
          ]
        }
      }
    ]
  };

  const options = {
    "method": "post",
    "contentType": "application/json",
    "payload": JSON.stringify(payload),
    "muteHttpExceptions": true
  };

  try {
    const response = UrlFetchApp.fetch(webhookUrl, options);
    console.log(`Chat Response Code: ${response.getResponseCode()}`);
    if (response.getResponseCode() !== 200) {
      console.error("Chat Post Error:", response.getContentText());
    }
  } catch (e) {
    console.error("Failed to post to chat:", e);
  }
}

/**
 * HELPER: Splits Markdown into separate widgets and dividers to bypass Chat's line-squashing
 */
function buildMarkdownWidgets(text) {
  const widgets = [];
  
  // 1. Split text by double newlines into distinct logical chunks
  const sections = text.split(/\n\n+/);
  
  sections.forEach((section, index) => {
    if (section.trim().length > 0) {
      
      // 2. Fix inner newlines. Standard Markdown often collapses single newlines into spaces.
      // Appending two spaces before a newline forces a hard break in Markdown.
      const formattedSection = section.trim().replace(/([^\s])\n/g, '$1  \n');
      
      widgets.push({
        textParagraph: {
          text: formattedSection,
          textSyntax: "MARKDOWN"
        }
      });
      
      // 3. Add a visual horizontal divider between major sections
      if (index < sections.length - 1) {
        widgets.push({ divider: {} });
      }
    }
  });
  
  return widgets;
}

/**
 * Helper to get a date string (YYYY-MM-DD) subtracted by N days
 */
function getDateMinusDays(daysToSubtract) {
  const date = new Date();
  date.setDate(date.getDate() - daysToSubtract);
  return Utilities.formatDate(date, Session.getScriptTimeZone(), 'yyyy-MM-dd');
}

/**
 * Main Gemini API Function
 */
function callGeminiAPI(prompt, modelId) {
  const scriptProperties = PropertiesService.getScriptProperties();
  const apiKey = scriptProperties.getProperty('GEMINI_API_KEY');
  
  if (!apiKey) {
    console.error("❌ ERROR: GEMINI_API_KEY is missing.");
    return "Error: No API Key";
  }

  const apiMethod = "streamGenerateContent";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelId}:${apiMethod}?key=${apiKey}`;

  const requestBody = {
    "contents": [
      {
        "role": "user",
        "parts": [{ "text": prompt }]
      }
    ],
    "generationConfig": {
      "thinkingConfig": {
        "thinkingLevel": "HIGH"
      }
    },
    "tools": [
      { "googleSearch": {} },
      { "urlContext": {} }
    ]
  };

  const options = {
    "method": "post",
    "contentType": "application/json",
    "payload": JSON.stringify(requestBody),
    "muteHttpExceptions": true
  };

  try {
    const response = UrlFetchApp.fetch(url, options);
    const responseCode = response.getResponseCode();
    const responseText = response.getContentText();

    if (responseCode !== 200) {
      console.error("❌ API Failure:", responseText);
      return `API Failed: ${responseText}`;
    }

    const jsonArray = JSON.parse(responseText);
    return parseGeminiResponse(jsonArray);

  } catch (e) {
    console.error("❌ Exception:", e);
    return "Exception: " + e.toString();
  }
}

/**
 * Parser for Streamed Response
 */
function parseGeminiResponse(jsonArray) {
  let fullText = "";
  if (!Array.isArray(jsonArray)) return "Error: Expected JSON array.";

  jsonArray.forEach(chunk => {
    if (chunk.candidates && chunk.candidates[0] && chunk.candidates[0].content) {
      const parts = chunk.candidates[0].content.parts;
      if (parts) {
        parts.forEach(part => {
          if (part.text) fullText += part.text;
        });
      }
    }
  });
  return fullText;
}

function maskApiKey(text) {
    if (typeof text !== "string") {
        return text; // Return non-strings as is
    }
    return text.replace(/([?&])key=[^&\s]+/, "$1key=REDACTED");
}
