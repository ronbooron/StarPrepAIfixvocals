// api/check-stems.js — Check vocal separation status via Kie.ai
// Called from frontend polling loop

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();

  var KIE_API_KEY = process.env.KIE_API_KEY;
  if (!KIE_API_KEY) {
    return res.status(500).json({ error: 'KIE_API_KEY not configured' });
  }

  var sepTaskId = req.query.sepTaskId;
  if (!sepTaskId) {
    return res.status(400).json({ error: 'sepTaskId required' });
  }

  try {
    var checkResp = await fetch(
      'https://api.kie.ai/api/v1/vocal-removal/record-info?taskId=' + sepTaskId,
      { headers: { 'Authorization': 'Bearer ' + KIE_API_KEY } }
    );

    if (!checkResp.ok) {
      return res.status(200).json({ ready: false, status: 'POLLING' });
    }

    var checkResult = await checkResp.json();
    var data = checkResult.data || {};
    var status = data.status;

    console.log('🔍 Stem check:', sepTaskId, '| status:', status);

    if (status === 'SUCCESS' || status === 'FIRST_SUCCESS' || status === 'COMPLETE') {
      var response = data.response;
      var vocalsUrl = null;
      var instrumentalUrl = null;

      if (response) {
        // Try various field names Kie.ai might use
        vocalsUrl = response.vocal || response.vocals || response.vocal_url || null;
        instrumentalUrl = response.accompaniment || response.instrumental || 
                         response.no_vocals || response.accompaniment_url || null;

        // Check sunoData array format
        if (response.sunoData && Array.isArray(response.sunoData)) {
          for (var i = 0; i < response.sunoData.length; i++) {
            var stem = response.sunoData[i];
            if (stem.type === 'vocal' || stem.stemType === 'vocal') {
              vocalsUrl = stem.audioUrl || stem.audio_url || stem.url;
            }
            if (stem.type === 'accompaniment' || stem.type === 'instrumental' || 
                stem.stemType === 'accompaniment' || stem.stemType === 'instrumental') {
              instrumentalUrl = stem.audioUrl || stem.audio_url || stem.url;
            }
          }
        }

        // Check data array format
        if (response.data && Array.isArray(response.data)) {
          for (var j = 0; j < response.data.length; j++) {
            var item = response.data[j];
            if (item.type === 'vocal' || item.stemType === 'vocal') {
              vocalsUrl = item.audioUrl || item.audio_url || item.url;
            }
            if (item.type === 'accompaniment' || item.type === 'instrumental' ||
                item.stemType === 'accompaniment' || item.stemType === 'instrumental') {
              instrumentalUrl = item.audioUrl || item.audio_url || item.url;
            }
          }
        }
      }

      console.log('   ✅ Stems ready!');
      console.log('   Vocals:', (vocalsUrl || 'N/A').substring(0, 80));
      console.log('   Instrumental:', (instrumentalUrl || 'N/A').substring(0, 80));
      console.log('   Raw response keys:', response ? Object.keys(response).join(', ') : 'none');

      return res.status(200).json({
        ready: true,
        status: 'SUCCESS',
        vocalsUrl: vocalsUrl,
        instrumentalUrl: instrumentalUrl,
      });
    }

    if (status === 'FAILED' || status === 'CREATE_TASK_FAILED') {
      console.log('   ❌ Separation failed:', data.errorMessage);
      return res.status(200).json({
        ready: false,
        status: 'FAILED',
        error: data.errorMessage || 'Vocal separation failed',
      });
    }

    // Still processing
    return res.status(200).json({ ready: false, status: status || 'PROCESSING' });

  } catch (error) {
    console.error('❌ check-stems error:', error);
    return res.status(500).json({ error: error.message });
  }
};
