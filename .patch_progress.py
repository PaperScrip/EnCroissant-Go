
from pathlib import Path
p = Path('/workspace/en-croissant-android/src/components/engines/EnginesPage.tsx')
s = p.read_text()
BT = chr(96)

s = s.replace('import { useEffect, useMemo, useState } from "react";', 'import { useEffect, useMemo, useRef, useState } from "react";', 1)
s = s.replace('import { commands } from "@/bindings";', 'import { commands, events } from "@/bindings";', 1)

old = '''  const [weightUrl, setWeightUrl] = useState("");
  const [downloading, setDownloading] = useState(false);
'''
new = '''  const [weightUrl, setWeightUrl] = useState("");
  const [downloading, setDownloading] = useState(false);
  const [downloadId, setDownloadId] = useState<string | null>(null);
  const [dlProgress, setDlProgress] = useState<{
    downloaded: number;
    total: number | null;
    percent: number;
  } | null>(null);
  const downloadIdRef = useRef<string | null>(null);

  useEffect(() => {
    const unlisten = events.progressEvent.listen(({ payload }) => {
      if (!downloadIdRef.current || payload.id !== downloadIdRef.current) return;
      const downloaded = typeof payload.downloaded === "number" ? payload.downloaded : 0;
      const total = typeof payload.total === "number" && payload.total > 0 ? payload.total : null;
      setDlProgress({ downloaded, total, percent: payload.progress ?? 0 });
    });
    return () => {
      unlisten.then((f) => f());
    };
  }, []);
'''
assert old in s
s = s.replace(old, new, 1)

old = '''    setDownloading(true);
    try {
      const weightsDir = await getEngineWeightsDir();
      const rawName = deriveFilenameFromUrl(trimmed, defaultFileName);'''
new = '''    setDownloading(true);
    const id = "weight_" + engine.id + "_" + Date.now();
    downloadIdRef.current = id;
    setDownloadId(id);
    setDlProgress({ downloaded: 0, total: null, percent: 0 });
    try {
      const weightsDir = await getEngineWeightsDir();
      const rawName = deriveFilenameFromUrl(trimmed, defaultFileName);'''
assert old in s
s = s.replace(old, new, 1)

old = '      const res = await commands.downloadFile(\n        ' + BT + 'weight_' + chr(36) + '{engine.id}_' + chr(36) + '{Date.now()}' + BT + ','
new = '      const res = await commands.downloadFile(\n        id,'
assert old in s, 'download call not found'
s = s.replace(old, new, 1)

old = '''    } finally {
      setDownloading(false);
    }
  }

  async function handleImportLocalWeight() {'''
new = '''    } finally {
      setDownloading(false);
      downloadIdRef.current = null;
      setDownloadId(null);
    }
  }

  async function handleImportLocalWeight() {'''
assert old in s
s = s.replace(old, new, 1)

old = '''            onClick={() => void handleImportLocalWeight()}
          >
            Local
          </Button>
        </Group>
      </Stack>
    </Paper>'''
new = '''            onClick={() => void handleImportLocalWeight()}
          >
            Local
          </Button>
        </Group>
        {downloading && downloadId && (
          <Stack gap={2} className="engine-weight-download-progress">
            <Progress
              size="md"
              radius="xl"
              striped
              animated
              value={dlProgress?.total ? Math.min(100, dlProgress.percent) : 100}
              aria-label="Download progress"
            />
            <Text size="xs" c="dimmed" ta="right">
              {formatDownloadProgress(dlProgress)}
            </Text>
          </Stack>
        )}
      </Stack>
    </Paper>'''
assert old in s
s = s.replace(old, new, 1)

import re
m = re.search(r'import \{([^}]*)\} from "@mantine/core";', s)
assert m
names = m.group(1)
if 'Progress' not in names:
    s = s.replace(m.group(0), 'import {' + names.rstrip() + '  Progress,\n} from "@mantine/core";', 1)

helper = '''
function formatDownloadProgress(
  p: { downloaded: number; total: number | null; percent: number } | null,
): string {
  const mb = (n: number) => (n / (1024 * 1024)).toFixed(1) + " MB";
  if (!p || p.downloaded === 0) return "Starting download\\u2026";
  if (p.total) {
    return Math.min(100, p.percent).toFixed(1) + "%  \\u00b7  " + mb(p.downloaded) + " / " + mb(p.total);
  }
  return mb(p.downloaded) + " downloaded";
}

function NeuralNetworkWeightsCard({'''
helper = helper.replace('\\u2026', '\u2026').replace('\\u00b7', '\u00b7')
assert '\nfunction NeuralNetworkWeightsCard({' in s
s = s.replace('\nfunction NeuralNetworkWeightsCard({', helper, 1)
p.write_text(s)
print('ok')
