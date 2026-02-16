// api/transcribe.js — Transcribe audio
// v54: HuggingFace FREE Inference API as PRIMARY (binary POST)
//      Replicate as fallback
// Uses: process.env.HF_TOKEN + process.env.REPLICATE_API_TOKEN

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();

  var REPLICATE_API_TOKEN = process.env.REPLICATE_API_TOKEN;
  var HF_TOKEN = process.env.HF_TOKEN;

  // GET health check
  if (req.method === 'GET') {
    return res.status(200).json({
      status: 'ok',
      version: 'v61',
      hfToken: HF_TOKEN ? 'SET (' + HF_TOKEN.substring(0, 5) + '...)' : 'NOT SET',
      replicateToken: REPLICATE_API_TOKEN ? 'SET' : 'NOT SET',
    });
  }

  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    var audioUrl = (req.body.audioUrl && !req.body.audioUrl.startsWith('data:')) ? req.body.audioUrl : null;
    var audioBase64 = req.body.audioBase64 || null;

    console.log('🎧 Transcribe v54');
    console.log('   Hosted URL:', audioUrl ? audioUrl.substring(0, 80) : 'none');
    console.log('   Base64:', audioBase64 ? Math.round(audioBase64.length / 1024) + ' KB' : 'none');

    var text = null;
    var lastError = '';

    // ════════════════════════════════════════════════════════════
    // Approach 1: HuggingFace FREE Inference API
    // POST raw audio bytes to /models/openai/whisper-large-v3-turbo
    // This is the SERVERLESS free tier — no billing needed, just HF_TOKEN
    // ════════════════════════════════════════════════════════════
    if (HF_TOKEN) {
      // Download audio to get raw bytes
      var audioBytes = null;
      var contentType = 'audio/webm';

      if (audioUrl) {
        try {
          console.log('   📥 Downloading audio for HF...');
          var dlResp = await fetch(audioUrl, { signal: AbortSignal.timeout(15000) });
          if (dlResp.ok) {
            audioBytes = Buffer.from(await dlResp.arrayBuffer());
            contentType = dlResp.headers.get('content-type') || 'audio/webm';
            console.log('   ✅ Downloaded:', audioBytes.length, 'bytes, type:', contentType);
          }
        } catch (dlErr) {
          console.warn('   ⚠️ Download failed:', dlErr.message);
        }
      }

      // Fall back to base64 if URL download failed
      if (!audioBytes && audioBase64) {
        var clean = audioBase64.replace(/^data:audio\/[a-zA-Z0-9.+-]+;base64,/, '');
        audioBytes = Buffer.from(clean, 'base64');
        contentType = 'audio/webm';
        console.log('   📦 Using base64:', audioBytes.length, 'bytes');
      }

      if (audioBytes && audioBytes.length > 100) {
        // Try multiple HF Whisper models
        var HF_MODELS = [
          'openai/whisper-large-v3-turbo',
          'openai/whisper-large-v3',
        ];

        for (var m = 0; m < HF_MODELS.length && !text; m++) {
          try {
            var model = HF_MODELS[m];
            var hfUrl = 'https://router.huggingface.co/hf-inference/models/' + model;
            console.log('   🤗 HF Inference API: ' + model + '...');

            var hfResp = await fetch(hfUrl, {
              method: 'POST',
              headers: {
                'Authorization': 'Bearer ' + HF_TOKEN,
                'Content-Type': contentType,
              },
              body: audioBytes,
              signal: AbortSignal.timeout(30000),
            });

            if (hfResp.ok) {
              var hfResult = await hfResp.json();
              console.log('   📋 HF response:', JSON.stringify(hfResult).substring(0, 200));

              // Response is usually { text: "transcribed words" }
              if (hfResult.text && hfResult.text.trim().length > 0) {
                text = hfResult.text.trim();
                console.log('   ✅ HF Whisper success:', text);
              }
            } else {
              var errBody = await hfResp.text();
              console.warn('   ⚠️ HF ' + model + ' HTTP ' + hfResp.status + ':', errBody.substring(0, 200));
              
              // 503 = model loading, wait and retry once
              if (hfResp.status === 503) {
                console.log('   ⏳ Model loading, waiting 10s...');
                await new Promise(function(r) { setTimeout(r, 10000); });
                
                var retryResp = await fetch(hfUrl, {
                  method: 'POST',
                  headers: {
                    'Authorization': 'Bearer ' + HF_TOKEN,
                    'Content-Type': contentType,
                  },
                  body: audioBytes,
                  signal: AbortSignal.timeout(30000),
                });

                if (retryResp.ok) {
                  var retryResult = await retryResp.json();
                  if (retryResult.text && retryResult.text.trim().length > 0) {
                    text = retryResult.text.trim();
                    console.log('   ✅ HF Whisper retry success:', text);
                  }
                }
              }
            }
          } catch (hfErr) {
            lastError = 'HF ' + model + ': ' + hfErr.message;
            console.warn('   ⚠️ ' + lastError);
          }
        }
      }
    } else {
      console.log('   ⚠️ No HF_TOKEN — skipping HuggingFace');
    }

    // ════════════════════════════════════════════════════════════
    // Approach 2: Replicate Whisper (needs valid token + billing)
    // ════════════════════════════════════════════════════════════
    if (!text && REPLICATE_API_TOKEN) {
      // Build inputs
      var audioInputs = [];
      if (audioUrl) audioInputs.push({ label: 'hosted-url', value: audioUrl });
      if (audioBase64) {
        var cleanB64 = audioBase64.replace(/^data:audio\/[a-zA-Z0-9.+-]+;base64,/, '');
        audioInputs.push({ label: 'data-uri', value: 'data:audio/webm;base64,' + cleanB64 });
      }

      var MODELS = [
        {
          name: 'incredibly-fast-whisper',
          url: 'https://api.replicate.com/v1/predictions',
          version: '3ab86df6c8f54c11309d4d1f930ac292bad43ace52d10c80d87eb258b3c9f79c',
          makeInput: function(audio) { return { audio: audio, task: 'transcribe', language: 'english', batch_size: 64 }; },
        },
      ];

      for (var mi = 0; mi < MODELS.length && !text; mi++) {
        for (var ai = 0; ai < audioInputs.length && !text; ai++) {
          try {
            var rModel = MODELS[mi];
            var inp = audioInputs[ai];
            console.log('   🔄 Replicate: ' + rModel.name + ' + ' + inp.label);

            var rResp = await fetch(rModel.url, {
              method: 'POST',
              headers: {
                Authorization: 'Bearer ' + REPLICATE_API_TOKEN,
                'Content-Type': 'application/json',
                Prefer: 'wait=60',
              },
              body: JSON.stringify({ version: rModel.version, input: rModel.makeInput(inp.value) }),
            });

            if (!rResp.ok) {
              var rErr = await rResp.text();
              throw new Error('HTTP ' + rResp.status + ': ' + rErr.slice(0, 150));
            }

            var pred = await rResp.json();
            if (pred.status === 'succeeded' && pred.output) {
              text = extractText(pred.output);
            } else if (pred.id) {
              for (var p = 0; p < 30; p++) {
                await new Promise(function(r) { setTimeout(r, 2000); });
                var sr = await fetch('https://api.replicate.com/v1/predictions/' + pred.id, {
                  headers: { Authorization: 'Bearer ' + REPLICATE_API_TOKEN },
                });
                if (!sr.ok) continue;
                var s = await sr.json();
                if (s.status === 'succeeded') { text = extractText(s.output); break; }
                if (s.status === 'failed' || s.status === 'canceled') break;
              }
            }
            if (text) console.log('   ✅ Replicate success:', text);
          } catch (repErr) {
            lastError = rModel.name + ': ' + repErr.message;
            console.warn('   ⚠️ ' + lastError);
          }
        }
      }
    }

    if (text && text.trim().length > 0) {
      return res.status(200).json({ success: true, text: text, words: text, transcription: text });
    }

    throw new Error('All transcription failed. Last: ' + lastError);
  } catch (error) {
    console.error('❌ Transcribe error:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
};

module.exports.config = { api: { bodyParser: { sizeLimit: '25mb' } } };

function extractText(output) {
  if (typeof output === 'string') return output.trim();
  if (output && output.text) return output.text.trim();
  if (output && output.transcription) return output.transcription.trim();
  if (Array.isArray(output)) {
    return output.map(function(s) { return typeof s === 'string' ? s : (s.text || ''); }).join(' ').trim() || null;
  }
  if (output && output.segments && Array.isArray(output.segments)) {
    return output.segments.map(function(s) { return s.text || ''; }).join(' ').trim();
  }
  return null;
}
