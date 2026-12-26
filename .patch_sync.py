
p='src/utils/bundledEngines.ts'
s=open(p).read()

old_start = "  if (hasRodent) {\n    void ensureRodentPersonalitiesUnpacked();\n  }\n"
assert old_start in s
s = s.replace(old_start, old_start + """
  // Unpack APK-bundled SF19 NNUE + Lc0 network before wiring engine settings.
  const bundledWeights: BundledWeightPaths =
    hasSf || hasLc0 ? await ensureBundledWeightsUnpacked() : {};
  const migrateWeights =
    typeof localStorage !== "undefined" &&
    localStorage.getItem(BUNDLED_WEIGHTS_MIGRATION_KEY) !== "1";
  let weightsMigrationDone = true;
""",1)

old = """        if (existing.path !== sfPath || settingsChanged) {
          next[idx] = { ...existing, path: sfPath, settings };
          changed = true;
          info(`Refreshed bundled Stockfish 19 path: ${sfPath}`);
        }
      } else {
        const sfEngine: LocalEngine = {"""
new = """        if (bundledWeights.sfEvalFile) {
          const current = settings.find((s) => s.name === "EvalFile");
          const currentValue = typeof current?.value === "string" ? current.value.trim() : "";
          // One-time migration on overwrite install, or whenever EvalFile is unset.
          if ((migrateWeights || currentValue === "") &&
              upsertSetting(settings, "EvalFile", bundledWeights.sfEvalFile)) {
            settingsChanged = true;
          }
        } else if (migrateWeights && hasSf) {
          weightsMigrationDone = false;
        }
        if (existing.path !== sfPath || settingsChanged) {
          next[idx] = { ...existing, path: sfPath, settings };
          changed = true;
          info(`Refreshed bundled Stockfish 19 path: ${sfPath}`);
        }
      } else {
        const sfEngine: LocalEngine = {"""
assert old in s
s = s.replace(old, new, 1)

old = """          settings: [
            { name: "Threads", value: 4 },
            { name: "Hash", value: 128 },
            { name: "MultiPV", value: 3 },
          ],
        };
        next.unshift(sfEngine);"""
new = """          settings: [
            { name: "Threads", value: 4 },
            { name: "Hash", value: 128 },
            { name: "MultiPV", value: 3 },
            ...(bundledWeights.sfEvalFile
              ? [{ name: "EvalFile", value: bundledWeights.sfEvalFile }]
              : []),
          ],
        };
        next.unshift(sfEngine);"""
assert old in s
s = s.replace(old, new, 1)

old = """        if (existing.path !== lc0Path || settingsChanged) {
          next[idx] = { ...existing, path: lc0Path, settings };
          changed = true;
          info(`Refreshed bundled Lc0 path: ${lc0Path}`);
        }
      } else {
        const lc0Engine: LocalEngine = {"""
new = """        if (bundledWeights.lc0WeightsFile) {
          const current = settings.find((s) => s.name === "WeightsFile");
          const currentValue = typeof current?.value === "string" ? current.value.trim() : "";
          // One-time migration on overwrite install, or whenever WeightsFile is unset.
          if ((migrateWeights || currentValue === "") &&
              upsertSetting(settings, "WeightsFile", bundledWeights.lc0WeightsFile)) {
            settingsChanged = true;
          }
        } else if (migrateWeights && hasLc0) {
          weightsMigrationDone = false;
        }
        if (existing.path !== lc0Path || settingsChanged) {
          next[idx] = { ...existing, path: lc0Path, settings };
          changed = true;
          info(`Refreshed bundled Lc0 path: ${lc0Path}`);
        }
      } else {
        const lc0Engine: LocalEngine = {"""
assert old in s
s = s.replace(old, new, 1)

old = """          settings: [
            { name: "Backend", value: "opencl" },
            { name: "MultiPV", value: 3 },
          ],
        };
        next.push(lc0Engine);"""
new = """          settings: [
            { name: "Backend", value: "opencl" },
            { name: "MultiPV", value: 3 },
            ...(bundledWeights.lc0WeightsFile
              ? [{ name: "WeightsFile", value: bundledWeights.lc0WeightsFile }]
              : []),
          ],
        };
        next.push(lc0Engine);"""
assert old in s
s = s.replace(old, new, 1)

old = """    return next;
  });

  return changed;
}"""
new = """    return next;
  });

  if (
    migrateWeights &&
    weightsMigrationDone &&
    (!hasSf || Boolean(bundledWeights.sfEvalFile)) &&
    (!hasLc0 || Boolean(bundledWeights.lc0WeightsFile)) &&
    typeof localStorage !== "undefined"
  ) {
    localStorage.setItem(BUNDLED_WEIGHTS_MIGRATION_KEY, "1");
    info("Applied bundled weights migration (android-bundled-weights-v1)");
  }

  return changed;
}"""
assert old in s
s = s.replace(old, new, 1)
open(p,'w').write(s)
print('ok')
