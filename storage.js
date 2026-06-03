import * as FileSystem from "expo-file-system/legacy";

const BASE_DIR = FileSystem.documentDirectory + "julyeok/";
const LOGS_DIR = BASE_DIR + "logs/";
const SETTINGS_PATH = BASE_DIR + "settings.json";
const BACKUP_FILE_PREFIX = "julyeok-backup";
const BACKUP_VERSION = 1;

function pad(n) {
    return String(n).padStart(2, "0");
}

export function getTodayString() {
    const now = new Date();
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function getDefaultSettings() {
    return {
        drinks: [
            {
                id: "soju_bottle",
                name: "병 소주",
                archived: false,
                prices: [{ startDate: null, endDate: null, price: 3100 }],
            },
            {
                id: "soju_pet",
                name: "페트 소주",
                archived: false,
                prices: [{ startDate: null, endDate: null, price: 3100 }],
            },
            {
                id: "beer_can",
                name: "캔 맥주",
                archived: false,
                prices: [{ startDate: null, endDate: null, price: 3100 }],
            },
            {
                id: "beer_pet",
                name: "페트 맥주",
                archived: false,
                prices: [{ startDate: null, endDate: null, price: 3100 }],
            },
        ],
    };
}

async function ensureDir(dirUri) {
    const info = await FileSystem.getInfoAsync(dirUri);
    if (!info.exists) {
        await FileSystem.makeDirectoryAsync(dirUri, { intermediates: true });
    }
}

async function ensureBaseStructure() {
    await ensureDir(BASE_DIR);
    await ensureDir(LOGS_DIR);
}

async function readJson(path, fallbackValue) {
    await ensureBaseStructure();

    const info = await FileSystem.getInfoAsync(path);
    if (!info.exists) {
        return fallbackValue;
    }

    try {
        const text = await FileSystem.readAsStringAsync(path);
        if (!text) {
            return fallbackValue;
        }
        return JSON.parse(text);
    } catch (error) {
        console.error("JSON read error:", error);
        return fallbackValue;
    }
}

async function writeJson(path, value) {
    await ensureBaseStructure();
    await FileSystem.writeAsStringAsync(path, JSON.stringify(value));
}

function normalizePricePeriods(periods) {
    const list = Array.isArray(periods)
        ? periods.map((period) => ({
              startDate: period?.startDate ?? null,
              endDate: period?.endDate ?? null,
              price: Number(period?.price || 0),
          }))
        : [];

    list.sort((a, b) => String(a.startDate || "").localeCompare(String(b.startDate || "")));

    // 기존 데이터 마이그레이션:
    // 가격 이력이 1건뿐이고 종료일이 없으면 시작일은 null로 보정
    if (list.length === 1 && !list[0].endDate) {
        list[0].startDate = null;
    }

    return list;
}

function normalizeSettings(settings) {
    return {
        drinks: Array.isArray(settings?.drinks)
            ? settings.drinks.map((drink) => ({
                  id: drink?.id,
                  name: drink?.name || "",
                  archived: !!drink?.archived,
                  prices: normalizePricePeriods(drink?.prices),
              }))
            : [],
    };
}

export async function loadSettings() {
    const settings = await readJson(SETTINGS_PATH, null);

    if (!settings) {
        const defaults = getDefaultSettings();
        await writeJson(SETTINGS_PATH, defaults);
        return defaults;
    }

    const normalized = normalizeSettings(settings);
    await writeJson(SETTINGS_PATH, normalized);
    return normalized;
}

export async function saveSettings(settings) {
    const normalized = normalizeSettings(settings);
    await writeJson(SETTINGS_PATH, normalized);
    return normalized;
}

export function getMonthKey(dateStr) {
    return dateStr.slice(0, 7);
}

function getMonthLogPath(monthKey) {
    return `${LOGS_DIR}${monthKey}.json`;
}

export async function loadMonthLog(monthKey) {
    return await readJson(getMonthLogPath(monthKey), {});
}

export async function loadDayLog(dateStr) {
    const monthKey = getMonthKey(dateStr);
    const monthLog = await loadMonthLog(monthKey);
    return monthLog[dateStr] || {};
}

export async function saveDayLog(dateStr, dayLog) {
    const monthKey = getMonthKey(dateStr);
    const monthLog = await loadMonthLog(monthKey);

    const cleaned = Object.fromEntries(Object.entries(dayLog || {}).filter(([, qty]) => Number(qty) > 0));

    if (Object.keys(cleaned).length === 0) {
        delete monthLog[dateStr];
    } else {
        monthLog[dateStr] = cleaned;
    }

    await writeJson(getMonthLogPath(monthKey), monthLog);
    return monthLog;
}

export function getPriceForDate(drink, dateStr) {
    if (!drink || !Array.isArray(drink.prices) || drink.prices.length === 0) {
        return 0;
    }

    const periods = drink.prices
        .slice()
        .sort((a, b) => String(a.startDate || "").localeCompare(String(b.startDate || "")));

    // 1. 정확히 해당 날짜를 포함하는 구간 우선
    const exact = periods.find((period) => {
        const startOk = !period.startDate || period.startDate <= dateStr;
        const endOk = !period.endDate || dateStr <= period.endDate;
        return startOk && endOk;
    });

    if (exact) {
        return Number(exact.price || 0);
    }

    // 2. 과거 날짜인데 첫 가격구간보다 이전이면 가장 오래된 가격 사용
    if (periods[0]?.startDate && dateStr < periods[0].startDate) {
        return Number(periods[0].price || 0);
    }

    // 3. 그 외에는 시작일 기준으로 가장 가까운 이전 가격 사용
    const previous = periods
        .filter((period) => !period.startDate || period.startDate <= dateStr)
        .sort((a, b) => String(a.startDate || "").localeCompare(String(b.startDate || "")))
        .pop();

    if (previous) {
        return Number(previous.price || 0);
    }

    return Number(periods[0]?.price || 0);
}

function normalizeMonthLog(monthLog) {
    if (!monthLog || typeof monthLog !== "object" || Array.isArray(monthLog)) {
        return {};
    }

    const normalized = {};

    Object.entries(monthLog).forEach(([dateStr, dayLog]) => {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
            return;
        }

        if (!dayLog || typeof dayLog !== "object" || Array.isArray(dayLog)) {
            return;
        }

        const cleaned = Object.fromEntries(
            Object.entries(dayLog)
                .map(([drinkId, qty]) => [drinkId, Number(qty) || 0])
                .filter(([, qty]) => qty > 0),
        );

        if (Object.keys(cleaned).length > 0) {
            normalized[dateStr] = cleaned;
        }
    });

    return normalized;
}

async function listLogFileNames() {
    await ensureBaseStructure();
    const names = await FileSystem.readDirectoryAsync(LOGS_DIR);
    return names.filter((name) => name.endsWith(".json"));
}

async function clearAllLogFiles() {
    const names = await listLogFileNames();

    await Promise.all(names.map((name) => FileSystem.deleteAsync(`${LOGS_DIR}${name}`, { idempotent: true })));
}

export async function createBackupFile() {
    await ensureBaseStructure();

    const settings = await loadSettings();
    const fileNames = await listLogFileNames();
    const logs = {};

    for (const fileName of fileNames) {
        const monthKey = fileName.replace(/\.json$/, "");
        logs[monthKey] = await loadMonthLog(monthKey);
    }

    const backup = {
        app: "julyeok",
        type: "backup",
        version: BACKUP_VERSION,
        exportedAt: new Date().toISOString(),
        settings,
        logs,
    };

    const backupPath = FileSystem.cacheDirectory + `${BACKUP_FILE_PREFIX}-${getTodayString()}.json`;

    await FileSystem.writeAsStringAsync(backupPath, JSON.stringify(backup));

    return backupPath;
}

export async function importBackupFromUri(uri) {
    const text = await FileSystem.readAsStringAsync(uri);

    let parsed;
    try {
        parsed = JSON.parse(text);
    } catch (error) {
        throw new Error("backup_parse_failed");
    }

    if (
        !parsed ||
        typeof parsed !== "object" ||
        parsed.app !== "julyeok" ||
        parsed.type !== "backup" ||
        !parsed.settings ||
        !parsed.logs ||
        typeof parsed.logs !== "object"
    ) {
        throw new Error("backup_invalid");
    }

    const normalizedSettings = normalizeSettings(parsed.settings);
    const normalizedLogs = {};

    Object.entries(parsed.logs).forEach(([monthKey, monthLog]) => {
        if (!/^\d{4}-\d{2}$/.test(monthKey)) {
            return;
        }

        const cleanedMonthLog = normalizeMonthLog(monthLog);
        if (Object.keys(cleanedMonthLog).length > 0) {
            normalizedLogs[monthKey] = cleanedMonthLog;
        }
    });

    await saveSettings(normalizedSettings);
    await clearAllLogFiles();

    for (const [monthKey, monthLog] of Object.entries(normalizedLogs)) {
        await writeJson(getMonthLogPath(monthKey), monthLog);
    }

    return {
        settings: normalizedSettings,
        importedMonthKeys: Object.keys(normalizedLogs),
    };
}
