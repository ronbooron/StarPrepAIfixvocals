// api/start-stems.js — Start vocal/instrumental separation via Kie.ai
// Uses start/poll pattern to avoid Vercel timeout
// Kie.ai has the song already (same platform), so this is the cleanest approach

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  var KIE_API_KEY = process.env.KIE_API_KEY;
  if (!KIE_API_KEY) {
    return res.status(500).json({ error: 'KIE_API_KEY not configured' });
  }

  try {
    var { taskId, audioId } = req.body;
    if (!taskId || !audioId) {
      return res.status(400).json({ error: 'taskId and audioId required' });
    }

    console.log('🎼 Starting Kie.ai vocal separation...');
    console.log('   Song taskId:', taskId);
    console.log('   Song audioId:', audioId);

    var startResp = await fetch('https://api.kie.ai/api/v1/vocal-removal/generate', {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + KIE_API_KEY,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        taskId: taskId,
        audioId: audioId,
        type: 'separate_vocal',
        callBackUrl: 'https://httpbin.org/post',
      }),
    });

    var startResult = await startResp.json();
    console.log('   Kie response:', JSON.stringify(startResult).substring(0, 300));

    if (startResult.code !== 200) {
      throw new Error('Kie vocal sep error: ' + (startResult.msg || JSON.stringify(startResult)));
    }

    var sepTaskId = startResult.data?.taskId || startResult.data?.task_id;
    if (!sepTaskId) {
      throw new Error('No separation taskId returned from Kie.ai');
    }

    console.log('   ✅ Separation started, sepTaskId:', sepTaskId);
    return res.status(200).json({ success: true, sepTaskId: sepTaskId });

  } catch (error) {
    console.error('❌ start-stems error:', error);
    return res.status(500).json({ error: error.message });
  }
};
