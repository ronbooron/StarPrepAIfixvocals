// api/separate-stems.js — Separate vocals from instrumentals using Demucs
// v72: Added Replicate Files API as fallback upload when Uploadcare fails
//
// Returns: { vocalsUrl, instrumentalUrl, stemUrls: { drums, bass, other } }

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  var REPLICATE_API_TOKEN = process.env.REPLICATE_API_TOKEN;
  var HF_TOKEN = process.env.HF_TOKEN;

  try {
    var audioUrl = req.body.audioUrl;
    if (!audioUrl) return res.status(400).json({ error: 'audioUrl required' });

    console.log('🎵 Separating stems v52...');
    console.log('   Audio:', audioUrl.substring(0, 80));

    var result = null;

    // ════════════════════════════════════════════════════════════
    // Approach 1: HuggingFace Gradio API (free, no auth needed)
    // Uses abidlabs/music-separation (Demucs v4, running on T4)
    // ════════════════════════════════════════════════════════════
    try {
      console.log('   🤗 Trying HuggingFace Demucs...');
      result = await tryHuggingFace(audioUrl, HF_TOKEN);
      if (result) console.log('   ✅ HuggingFace Demucs succeeded!');
    } catch (hfErr) {
      console.warn('   ⚠️ HuggingFace failed:', hfErr.message);
    }

    // ════════════════════════════════════════════════════════════
    // Approach 2: Replicate (needs valid token + billing)
    // ════════════════════════════════════════════════════════════
    if (!result && REPLICATE_API_TOKEN) {
      try {
        console.log('   🔄 Trying Replicate Demucs...');
        result = await tryReplicate(audioUrl, REPLICATE_API_TOKEN);
        if (result) console.log('   ✅ Replicate Demucs succeeded!');
      } catch (repErr) {
        console.warn('   ⚠️ Replicate failed:', repErr.message);
      }
    }

    // ════════════════════════════════════════════════════════════
    // Approach 3: Kie.ai Vocal Separation (uses the SAME platform that generated the song)
    // Requires taskId and audioId from the song generation step
    // ════════════════════════════════════════════════════════════
    var KIE_API_KEY = process.env.KIE_API_KEY;
    var songTaskId = req.body.taskId;
    var songAudioId = req.body.audioId;
    
    if (!result && KIE_API_KEY && songTaskId && songAudioId) {
      try {
        console.log('   🎵 Trying Kie.ai vocal separation (taskId:', songTaskId, ')...');
        result = await tryKieVocalSep(songTaskId, songAudioId, KIE_API_KEY);
        if (result) console.log('   ✅ Kie.ai vocal separation succeeded!');
      } catch (kieErr) {
        console.warn('   ⚠️ Kie.ai vocal sep failed:', kieErr.message);
      }
    }

    if (!result) {
      throw new Error('All stem separation methods failed');
    }

    console.log('✅ Stems separated!');
    console.log('   Vocals:', (result.vocalsUrl || 'N/A').substring(0, 80));
    console.log('   Instrumental:', (result.instrumentalUrl || 'N/A').substring(0, 80));

    return res.status(200).json({
      success: true,
      vocalsUrl: result.vocalsUrl,
      instrumentalUrl: result.instrumentalUrl || audioUrl,
      stemUrls: result.stemUrls || null,
      vocalsBase64: result.vocalsBase64 || null,  // v64: bypass Uploadcare — send raw audio
      vocalsBase64Type: result.vocalsBase64Type || null,
    });
  } catch (error) {
    console.error('❌ Stems error:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
};

module.exports.config = { api: { bodyParser: { sizeLimit: '25mb' } } };

// ════════════════════════════════════════════════════════════
// HuggingFace Gradio API — abidlabs/music-separation
// Uses the /call/predict -> /call/predict/{event_id} pattern
// Returns 2 stems: vocals + accompaniment (no_vocals)
// ════════════════════════════════════════════════════════════
async function tryHuggingFace(audioUrl, hfToken) {
  var HF_SPACES = [
    'https://abidlabs-music-separation.hf.space',
    'https://Thafx-Demucs-v4-2s-HT.hf.space',
  ];

  // Download audio first — we'll upload it to each space
  var audioBytes = null;
  try {
    console.log('   📥 Downloading audio for stem separation...');
    var dlResp = await fetch(audioUrl, { signal: AbortSignal.timeout(30000) });
    if (dlResp.ok) {
      audioBytes = Buffer.from(await dlResp.arrayBuffer());
      console.log('   ✅ Downloaded:', audioBytes.length, 'bytes');
    }
  } catch (dlErr) {
    console.warn('   ⚠️ Audio download failed:', dlErr.message);
    return null;
  }

  if (!audioBytes || audioBytes.length < 1000) {
    console.log('   ❌ No audio data to process');
    return null;
  }

  for (var s = 0; s < HF_SPACES.length; s++) {
    var space = HF_SPACES[s];
    try {
      console.log('   🤗 Trying space: ' + space);

      var headers = {};
      if (hfToken) headers['Authorization'] = 'Bearer ' + hfToken;

      // Health check
      try {
        var healthResp = await fetch(space + '/gradio_api/info', {
          headers: headers,
          signal: AbortSignal.timeout(8000),
        });
        if (!healthResp.ok) {
          console.log('   ⏭️ Space unhealthy (' + healthResp.status + ') — skipping');
          continue;
        }
        console.log('   ✅ Space is alive');
      } catch (healthErr) {
        console.log('   ⏭️ Space unreachable — skipping');
        continue;
      }

      // Upload audio to space
      var formData = new FormData();
      var blob = new Blob([audioBytes], { type: 'audio/mpeg' });
      formData.append('files', blob, 'audio.mp3');

      var uploadHeaders = {};
      if (hfToken) uploadHeaders['Authorization'] = 'Bearer ' + hfToken;

      var uploadResp = await fetch(space + '/gradio_api/upload', {
        method: 'POST',
        headers: uploadHeaders,
        body: formData,
        signal: AbortSignal.timeout(30000),
      });

      if (!uploadResp.ok) {
        console.log('   ❌ Upload failed:', uploadResp.status);
        continue;
      }

      var uploadPaths = await uploadResp.json();
      var audioPath = Array.isArray(uploadPaths) ? uploadPaths[0] : null;
      if (!audioPath) {
        console.log('   ❌ No upload path returned');
        continue;
      }
      console.log('   📤 Uploaded:', audioPath);

      // Submit job
      var submitHeaders = {};
      if (hfToken) submitHeaders['Authorization'] = 'Bearer ' + hfToken;
      submitHeaders['Content-Type'] = 'application/json';

      var submitResp = await fetch(space + '/gradio_api/call/predict', {
        method: 'POST',
        headers: submitHeaders,
        body: JSON.stringify({
          data: [{ path: audioPath, meta: { _type: 'gradio.FileData' } }],
        }),
        signal: AbortSignal.timeout(30000),
      });

      if (!submitResp.ok) {
        var errText = await submitResp.text();
        console.log('   Submit failed (' + submitResp.status + '):', errText.substring(0, 200));
        continue;
      }

      var submitResult = await submitResp.json();
      var eventId = submitResult.event_id;
      console.log('   Event ID:', eventId);

      if (!eventId) {
        console.log('   No event_id returned');
        continue;
      }

      // Poll for results via SSE — Demucs can take 30-120 seconds
      var getHeaders = {};
      if (hfToken) getHeaders['Authorization'] = 'Bearer ' + hfToken;

      var resultResp = await fetch(
        space + '/gradio_api/call/predict/' + eventId,
        { headers: getHeaders, signal: AbortSignal.timeout(150000) }
      );

      if (!resultResp.ok) {
        console.log('   Result fetch failed:', resultResp.status);
        continue;
      }

      var resultText = await resultResp.text();
      console.log('   SSE response length:', resultText.length);

      // Check for error
      if (resultText.includes('event: error')) {
        console.log('   HF space returned error:', resultText.substring(0, 300));
        continue;
      }

      // Parse SSE format — look for "event: complete" followed by "data: ..."
      var dataMatch = resultText.match(/event:\s*complete\s*\ndata:\s*(.+)/);
      var resultData = null;
      if (dataMatch) {
        resultData = JSON.parse(dataMatch[1]);
      } else {
        // Try simpler format
        dataMatch = resultText.match(/data:\s*(\[.+\])/);
        if (dataMatch) {
          resultData = JSON.parse(dataMatch[1]);
        }
      }

      if (!resultData) {
        console.log('   No result data from SSE');
        continue;
      }

      console.log('   Parsed output:', JSON.stringify(resultData).substring(0, 500));

      // abidlabs/music-separation returns [vocals_file, instrumental_file]
      if (Array.isArray(resultData) && resultData.length >= 2) {
        var vocalsFile = resultData[0];
        var instrumentalFile = resultData[1];

        console.log('   Raw vocals file:', JSON.stringify(vocalsFile).substring(0, 300));
        console.log('   Raw instrumental file:', JSON.stringify(instrumentalFile).substring(0, 300));

        // Try multiple URL patterns to download the actual audio files
        var vocalsBuffer = await downloadGradioFile(vocalsFile, space, hfToken);
        var instrumentalBuffer = await downloadGradioFile(instrumentalFile, space, hfToken);

        if (vocalsBuffer && instrumentalBuffer) {
          console.log('   ✅ Downloaded vocals:', vocalsBuffer.length, 'bytes');
          console.log('   ✅ Downloaded instrumental:', instrumentalBuffer.length, 'bytes');

          // v64: Always include base64 vocals — Uploadcare URLs are unreliable
          var vocalsBase64 = vocalsBuffer.toString('base64');
          console.log('   ✅ Vocals base64 size:', Math.round(vocalsBase64.length / 1024), 'KB');

          // v72: Try multiple upload services for reliable URLs
          var vocalsUrl = null;
          var instrumentalUrl = null;

          // Try 1: Uploadcare
          var UC_KEY = process.env.UPLOADCARE_PUBLIC_KEY;
          if (UC_KEY && !vocalsUrl) {
            vocalsUrl = await uploadToUploadcare(vocalsBuffer, 'vocals.wav', 'audio/wav', UC_KEY);
            instrumentalUrl = await uploadToUploadcare(instrumentalBuffer, 'instrumental.wav', 'audio/wav', UC_KEY);
          }

          // Try 2: Replicate Files API (if Uploadcare failed)
          var REP_TOKEN = process.env.REPLICATE_API_TOKEN;
          if (REP_TOKEN && !vocalsUrl) {
            console.log('   🔄 Uploadcare failed — trying Replicate Files API...');
            vocalsUrl = await uploadToReplicate(vocalsBuffer, 'vocals.wav', 'audio/wav', REP_TOKEN);
            instrumentalUrl = await uploadToReplicate(instrumentalBuffer, 'instrumental.wav', 'audio/wav', REP_TOKEN);
          }

          if (vocalsUrl && instrumentalUrl) {
            console.log('   ✅ Final vocals URL:', vocalsUrl);
            console.log('   ✅ Final instrumental URL:', instrumentalUrl);
            return {
              vocalsUrl: vocalsUrl,
              instrumentalUrl: instrumentalUrl,
              stemUrls: null,
              vocalsBase64: vocalsBase64,
              vocalsBase64Type: 'audio/wav',
            };
          }
          
          // v64: Even if Uploadcare fails, return base64 vocals
          console.log('   ⚠️ Uploadcare failed or no key — returning base64 vocals only');
          return {
            vocalsUrl: null,
            instrumentalUrl: null,
            stemUrls: null,
            vocalsBase64: vocalsBase64,
            vocalsBase64Type: 'audio/wav',
          };
        } else {
          console.log('   ❌ Failed to download one or both stem files from Gradio');
        }
      }

      console.log('   Unexpected output format');
    } catch (spaceErr) {
      console.warn('   Space ' + space + ' error:', spaceErr.message);
    }
  }

  return null;
}

// Download a file from a Gradio space output — tries multiple URL patterns
async function downloadGradioFile(fileOutput, spaceBase, hfToken) {
  if (!fileOutput) return null;

  // Build list of possible URLs to try
  var urlsToTry = [];

  // Extract the path from whatever format Gradio returns
  var filePath = null;
  if (typeof fileOutput === 'string') {
    if (fileOutput.startsWith('http')) urlsToTry.push(fileOutput);
    else filePath = fileOutput;
  } else if (fileOutput.url && fileOutput.url.startsWith('http')) {
    urlsToTry.push(fileOutput.url);
    // v64: Some spaces return URLs with /g/ prefix — also try without it
    if (fileOutput.url.includes('/g/gradio_api/')) {
      urlsToTry.push(fileOutput.url.replace('/g/gradio_api/', '/gradio_api/'));
    }
    // v64: Also extract path and try path-based URLs
    if (fileOutput.path) {
      filePath = fileOutput.path;
    }
  } else {
    filePath = fileOutput.path || fileOutput.url || fileOutput.name || null;
  }

  // If we got a local path, try both Gradio URL patterns
  if (filePath) {
    // Remove leading slash if present
    var cleanPath = filePath.startsWith('/') ? filePath : '/' + filePath;
    urlsToTry.push(spaceBase + '/gradio_api/file=' + cleanPath);  // New Gradio 4.x
    urlsToTry.push(spaceBase + '/file=' + cleanPath);              // Old Gradio 3.x
    urlsToTry.push(spaceBase + '/gradio_api/file' + cleanPath);   // Alternate pattern
  }

  console.log('   📥 Trying', urlsToTry.length, 'URL patterns for stem file...');

  var headers = {};
  if (hfToken) headers['Authorization'] = 'Bearer ' + hfToken;

  for (var i = 0; i < urlsToTry.length; i++) {
    try {
      console.log('   Try ' + (i + 1) + ':', urlsToTry[i].substring(0, 120));
      var resp = await fetch(urlsToTry[i], {
        headers: headers,
        signal: AbortSignal.timeout(30000),
      });

      if (!resp.ok) {
        console.log('   ❌ HTTP', resp.status);
        continue;
      }

      var contentType = resp.headers.get('content-type') || '';
      var buffer = Buffer.from(await resp.arrayBuffer());

      // Verify it's actual audio, not an HTML error page
      if (buffer.length < 50000) {
        var preview = buffer.slice(0, 50).toString('utf8');
        if (preview.includes('<!doctype') || preview.includes('<html')) {
          console.log('   ❌ Got HTML instead of audio');
          continue;
        }
      }

      if (buffer.length > 50000) {
        console.log('   ✅ Got audio:', buffer.length, 'bytes (' + contentType + ')');
        return buffer;
      }

      console.log('   ⚠️ File too small:', buffer.length, 'bytes');
    } catch (dlErr) {
      console.log('   ❌ Download error:', dlErr.message);
    }
  }

  return null;
}

// Upload a buffer to Uploadcare and return a public URL
async function uploadToUploadcare(buffer, filename, mimeType, ucKey) {
  try {
    var fd = new FormData();
    fd.append('UPLOADCARE_PUB_KEY', ucKey);
    fd.append('UPLOADCARE_STORE', '1');
    fd.append('file', new Blob([buffer], { type: mimeType }), filename);
    
    var resp = await fetch('https://upload.uploadcare.com/base/', {
      method: 'POST',
      body: fd,
      signal: AbortSignal.timeout(30000),
    });

    if (resp.ok) {
      var result = await resp.json();
      if (result.file) {
        var url = 'https://ucarecdn.com/' + result.file + '/';
        console.log('   ✅ Uploaded to Uploadcare:', url);
        return url;
      }
    } else {
      console.log('   ❌ Uploadcare HTTP', resp.status);
    }
  } catch (e) {
    console.log('   ❌ Uploadcare error:', e.message);
  }
  return null;
}

// v72: Upload a buffer to Replicate Files API and return a public URL
async function uploadToReplicate(buffer, filename, mimeType, apiToken) {
  try {
    var fd = new FormData();
    fd.append('content', new Blob([buffer], { type: mimeType }), filename);
    
    var resp = await fetch('https://api.replicate.com/v1/files', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + apiToken },
      body: fd,
      signal: AbortSignal.timeout(30000),
    });

    if (resp.ok) {
      var result = await resp.json();
      var url = result.urls && result.urls.get ? result.urls.get : result.url;
      if (url) {
        console.log('   ✅ Uploaded to Replicate:', url);
        return url;
      }
    } else {
      console.log('   ❌ Replicate upload HTTP', resp.status);
    }
  } catch (e) {
    console.log('   ❌ Replicate upload error:', e.message);
  }
  return null;
}


// ════════════════════════════════════════════════════════════
// Replicate Demucs — cjwbw/demucs
// Returns 4 stems: vocals, drums, bass, other
// ════════════════════════════════════════════════════════════
async function tryReplicate(audioUrl, apiToken) {
  var urls = [
    'https://api.replicate.com/v1/models/cjwbw/demucs/predictions',
    'https://api.replicate.com/v1/predictions',
  ];
  var bodies = [
    JSON.stringify({ input: { audio: audioUrl } }),
    JSON.stringify({ version: '25a173108cff36ef9f80f854c162d01df9e6528be175794b81158fa03836d953', input: { audio: audioUrl } }),
  ];

  for (var i = 0; i < urls.length; i++) {
    try {
      var r = await fetch(urls[i], {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + apiToken,
          'Content-Type': 'application/json',
          Prefer: 'wait=60',
        },
        body: bodies[i],
      });

      if (!r.ok) {
        console.log('   Replicate ' + (i === 0 ? 'model' : 'hash') + ' failed:', r.status);
        continue;
      }

      var pred = await r.json();

      // Poll if needed
      if (pred.status !== 'succeeded' && pred.id) {
        for (var j = 0; j < 60; j++) {
          await new Promise(function(resolve) { setTimeout(resolve, 3000); });
          var sr = await fetch('https://api.replicate.com/v1/predictions/' + pred.id, {
            headers: { Authorization: 'Bearer ' + apiToken },
          });
          pred = await sr.json();
          if (pred.status === 'succeeded') break;
          if (pred.status === 'failed') throw new Error(pred.error || 'Demucs failed');
        }
      }

      if (pred.status !== 'succeeded' || !pred.output) continue;

      if (typeof pred.output === 'object' && !Array.isArray(pred.output)) {
        var vocalsUrl = pred.output.vocals;
        var instrumentalUrl = pred.output.no_vocals || pred.output.accompaniment || null;
        var stemUrls = null;

        if (!instrumentalUrl && (pred.output.drums || pred.output.bass || pred.output.other)) {
          stemUrls = {
            drums: pred.output.drums || null,
            bass: pred.output.bass || null,
            other: pred.output.other || null,
          };
          instrumentalUrl = pred.output.other || pred.output.drums || pred.output.bass;
        }

        if (vocalsUrl) {
          return { vocalsUrl: vocalsUrl, instrumentalUrl: instrumentalUrl, stemUrls: stemUrls };
        }
      }
    } catch (repErr) {
      console.warn('   Replicate attempt ' + i + ' error:', repErr.message);
    }
  }

  return null;
}

// ════════════════════════════════════════════════════════════
// Kie.ai Vocal Separation — uses same platform as song generation
// Best quality since it separates from the original source
// ════════════════════════════════════════════════════════════
async function tryKieVocalSep(taskId, audioId, apiKey) {
  // Step 1: Start separation
  var startResp = await fetch('https://api.kie.ai/api/v1/vocal-removal/generate', {
    method: 'POST',
    headers: {
      'Authorization': 'Bearer ' + apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      taskId: taskId,
      audioId: audioId,
      type: 'separate_vocal',
      callBackUrl: 'https://httpbin.org/post',
    }),
  });

  if (!startResp.ok) {
    var errText = await startResp.text();
    throw new Error('Kie vocal sep HTTP ' + startResp.status + ': ' + errText.substring(0, 200));
  }

  var startResult = await startResp.json();
  console.log('      Kie vocal sep started:', JSON.stringify(startResult).substring(0, 200));

  if (startResult.code !== 200) {
    throw new Error('Kie vocal sep error: ' + (startResult.msg || JSON.stringify(startResult)));
  }

  var sepTaskId = startResult.data?.taskId || startResult.taskId;
  if (!sepTaskId) throw new Error('No taskId from Kie vocal sep');

  // Step 2: Poll for completion
  for (var i = 0; i < 30; i++) {
    await new Promise(function(r) { setTimeout(r, 3000); });

    var checkResp = await fetch('https://api.kie.ai/api/v1/vocal-removal/record-info?taskId=' + sepTaskId, {
      headers: { 'Authorization': 'Bearer ' + apiKey },
    });
    if (!checkResp.ok) continue;

    var checkResult = await checkResp.json();
    var status = checkResult.data?.status;

    if (status === 'SUCCESS' || status === 'FIRST_SUCCESS') {
      var response = checkResult.data?.response;
      var vocalsUrl = null;
      var instrumentalUrl = null;
      
      if (response) {
        vocalsUrl = response.vocal || response.vocals || null;
        instrumentalUrl = response.accompaniment || response.instrumental || response.no_vocals || null;
        
        if (Array.isArray(response)) {
          for (var j = 0; j < response.length; j++) {
            if (response[j].type === 'vocal' || response[j].type === 'vocals') vocalsUrl = response[j].url || response[j].audioUrl;
            if (response[j].type === 'accompaniment' || response[j].type === 'instrumental') instrumentalUrl = response[j].url || response[j].audioUrl;
          }
        }
      }

      if (vocalsUrl || instrumentalUrl) {
        console.log('      Kie vocal sep done! Vocals:', (vocalsUrl || 'N/A').substring(0, 60));
        return { vocalsUrl: vocalsUrl, instrumentalUrl: instrumentalUrl, stemUrls: null };
      }
    }

    if (status === 'FAILED' || status === 'CREATE_TASK_FAILED') {
      throw new Error('Kie vocal sep failed: ' + (checkResult.data?.errorMessage || 'Unknown'));
    }
  }

  throw new Error('Kie vocal sep timeout');
}
