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
  const dynamicPrompt = `Return summaries of three recent articles about permitting and licensing in the public sector from ${startDate} - ${endDate}.
The articles should be very specific to the federal government, a state government, or a city government. Avoid articles that talk in large terms about the importance of modernizing permitting and licensing; instead, research articles where an entity has actually improved their permitting and licensing.`;

  console.log("📝 Full Prompt:\n" + dynamicPrompt);

  // --- 3. Call Gemini API ---
  console.log("▶️ Calling Gemini...");
  const geminiData = callGeminiAPI(dynamicPrompt, modelId);
  
  // Apply citations to map inline [1] markers and generate the numbered list
  const formattedData = applyCitations(
    geminiData.text, 
    geminiData.groundingChunks, 
    geminiData.groundingSupports
  );

  console.log("🤖 Formatted Gemini Response:\n" + formattedData.citedText);
  if (formattedData.sourcesList) {
    console.log("🔗 Sources List:\n" + formattedData.sourcesList);
  }

  // --- 4. Post to Google Chat ---
  if (formattedData.citedText && !formattedData.citedText.startsWith("Error") && !formattedData.citedText.startsWith("API Failed") && !formattedData.citedText.startsWith("Exception")) {
    console.log("▶️ Posting to Google Chat...");
    
    postToGoogleChat(modelId, toolsDesc, dynamicPrompt, formattedData.citedText, formattedData.sourcesList);
    
    console.log("✅ Done.");
  } else {
    console.error("❌ Skipped Chat post due to Gemini error:", formattedData.citedText);
  }
}

/**
 * Sends a Cards V2 message to the Google Chat Webhook using split widgets for perfect spacing
 */
function postToGoogleChat(modelId, toolsDesc, prompt, geminiText, sourcesMarkdown) {
  const scriptProperties = PropertiesService.getScriptProperties();
  const webhookUrl = scriptProperties.getProperty('WEBHOOK_URL');

  // 1. Build the base sections (Prompt and Response)
  const sections = [
    {
      "header": "Prompt",
      "widgets": buildMarkdownWidgets(prompt)
    },
    {
      "header": "Gemini Response",
      "widgets": buildMarkdownWidgets(geminiText)
    }
  ];

  // 2. Add the Sources section if we generated a markdown list
  if (sourcesMarkdown && sourcesMarkdown.trim().length > 0) {
    sections.push({
      "header": "Sources & Citations",
      "widgets": buildMarkdownWidgets(sourcesMarkdown)
    });
  }

  // 3. Assemble the final Cards V2 payload
  const payload = {
    "cardsV2": [
      {
        "cardId": "gemini-weekly-report",
        "card": {
          "header": {
            "title": "Weekly Permitting & Licensing Report",
            "subtitle": `Model: ${modelId} | Tools: ${toolsDesc}`
          },
          "sections": sections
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
 * HELPER: Applies inline citations [1][2] to the text and builds a numbered source list
 */
function applyCitations(text, groundingChunks, groundingSupports) {
  if (!groundingChunks || groundingChunks.length === 0) {
    return { citedText: text, sourcesList: "" };
  }

  // 1. Create a mapping of unique sources to citation numbers (1, 2, 3...)
  const uniqueSources = [];
  const chunkIndexToCitationNum = {};
  const seenUris = new Map();

  groundingChunks.forEach((chunk, index) => {
    if (chunk.web && chunk.web.uri) {
      if (!seenUris.has(chunk.web.uri)) {
        const citeNum = uniqueSources.length + 1;
        seenUris.set(chunk.web.uri, citeNum);
        uniqueSources.push({
          num: citeNum,
          title: chunk.web.title || chunk.web.uri,
          uri: chunk.web.uri
        });
        chunkIndexToCitationNum[index] = citeNum;
      } else {
        chunkIndexToCitationNum[index] = seenUris.get(chunk.web.uri);
      }
    }
  });

  // 2. Insert inline citations based on `groundingSupports` mapping
  let citedText = text;
  
  if (groundingSupports && groundingSupports.length > 0) {
    const insertions = {}; 

    groundingSupports.forEach(support => {
      if (support.segment && support.groundingChunkIndices) {
        let exactJsEndIndex = -1;

        // Use segment.text to find the exact insertion point safely.
        // Fall back to translating the UTF-8 byte index if the text is omitted.
        if (support.segment.text) {
          const utf8Index = support.segment.endIndex;
          const hintIndex = utf8Index ? getJsIndexFromUtf8ByteIndex(text, utf8Index) : text.length;
          
          // Search for the exact phrase to pinpoint the end index
          const foundIdx = text.lastIndexOf(support.segment.text, hintIndex + 10);
          if (foundIdx !== -1) {
            exactJsEndIndex = foundIdx + support.segment.text.length;
          } else if (utf8Index) {
            exactJsEndIndex = getJsIndexFromUtf8ByteIndex(text, utf8Index);
          }
        } else if (support.segment.endIndex) {
          exactJsEndIndex = getJsIndexFromUtf8ByteIndex(text, support.segment.endIndex);
        }

        if (exactJsEndIndex !== -1 && exactJsEndIndex <= text.length) {
          if (!insertions[exactJsEndIndex]) insertions[exactJsEndIndex] = new Set();
          
          support.groundingChunkIndices.forEach(chunkIdx => {
            const citeNum = chunkIndexToCitationNum[chunkIdx];
            if (citeNum) insertions[exactJsEndIndex].add(citeNum);
          });
        }
      }
    });

    // Sort descending so insertions don't shift the indices of earlier operations
    const sortedIndices = Object.keys(insertions).map(Number).sort((a, b) => b - a);

    sortedIndices.forEach(index => {
      if (index <= citedText.length) {
        const citeNums = Array.from(insertions[index]).sort((a, b) => a - b);
        if (citeNums.length > 0) {
          // Generate clickable inline links: [[1]](url)
          const marker = citeNums.map(n => {
            const source = uniqueSources.find(s => s.num === n);
            return source ? `[[${n}]](${source.uri})` : `[${n}]`;
          }).join("");
          citedText = citedText.slice(0, index) + marker + citedText.slice(index);
        }
      }
    });
  }

  // 3. Build the Markdown numbered list for the bottom of the card
  let sourcesList = "";
  uniqueSources.forEach(source => {
    // Avoid Chat's auto-list formatting by using bold markers instead of "1. "
    sourcesList += `**[${source.num}]** [${source.title}](${source.uri})\n`;
  });

  return { citedText, sourcesList };
}

/**
 * HELPER: Converts a UTF-8 byte index from the Gemini API into a JavaScript UTF-16 string index.
 */
function getJsIndexFromUtf8ByteIndex(str, utf8Index) {
  let byteCount = 0;
  for (let i = 0; i < str.length; i++) {
    if (byteCount >= utf8Index) {
      return i;
    }
    const charCode = str.charCodeAt(i);
    if (charCode < 0x80) {
      byteCount += 1;
    } else if (charCode < 0x800) {
      byteCount += 2;
    } else if (charCode >= 0xD800 && charCode <= 0xDBFF) {
      byteCount += 4; // Surrogate pair represents a 4-byte UTF-8 character
      i++; // Skip the trailing surrogate
    } else {
      byteCount += 3;
    }
  }
  return str.length;
}

/**
 * HELPER: Splits Markdown into separate widgets and dividers to bypass Chat's line-squashing
 */
function buildMarkdownWidgets(text) {
  const widgets = [];
  // Split by double newlines to separate major sections with dividers
  const sections = text.split(/\n\n+/);
  
  sections.forEach((section, index) => {
    if (section.trim().length > 0) {
      // Replace single newlines with <br> to force a hard line break in Chat
      const formattedSection = section.trim().replace(/\n/g, '<br>');
      
      widgets.push({
        textParagraph: {
          text: formattedSection,
          textSyntax: "MARKDOWN"
        }
      });
      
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
    return { text: "Error: No API Key", groundingChunks: [], groundingSupports: [] };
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
      return { text: `API Failed: ${responseText}`, groundingChunks: [], groundingSupports: [] };
    }

    const jsonArray = JSON.parse(responseText);
    return parseGeminiResponse(jsonArray);

  } catch (e) {
    console.error("❌ Exception:", e);
    return { text: "Exception: " + e.toString(), groundingChunks: [], groundingSupports: [] };
  }
}

/**
 * Parser for Streamed Response - Extracts Text, Grounding Chunks, and Grounding Supports
 */
function parseGeminiResponse(jsonArray) {
  let fullText = "";
  let extractedChunks = [];
  let extractedSupports = [];

  if (!Array.isArray(jsonArray)) {
    return { text: "Error: Expected JSON array.", groundingChunks: [], groundingSupports: [] };
  }

  jsonArray.forEach(chunk => {
    if (chunk.candidates && chunk.candidates[0]) {
      const candidate = chunk.candidates[0];
      
      // 1. Extract the text parts
      if (candidate.content && candidate.content.parts) {
        candidate.content.parts.forEach(part => {
          if (part.text) fullText += part.text;
        });
      }

      // 2. Extract Grounding Metadata
      if (candidate.groundingMetadata) {
        if (candidate.groundingMetadata.groundingChunks) {
          extractedChunks = candidate.groundingMetadata.groundingChunks;
        }
        if (candidate.groundingMetadata.groundingSupports) {
          extractedSupports = candidate.groundingMetadata.groundingSupports;
        }
      }
    }
  });

  return {
    text: fullText,
    groundingChunks: extractedChunks,
    groundingSupports: extractedSupports
  };
}

function maskApiKey(text) {
    if (typeof text !== "string") {
        return text; 
    }
    return text.replace(/([?&])key=[^&\s]+/, "$1key=REDACTED");
}
