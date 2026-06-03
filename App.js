import React, { useEffect, useMemo, useState } from "react";
import * as DocumentPicker from "expo-document-picker";
import * as Sharing from "expo-sharing";
import {
    Alert,
    Dimensions,
    LogBox,
    Platform,
    Pressable,
    SafeAreaView,
    ScrollView,
    StyleSheet,
    Text,
    TextInput,
    View,
} from "react-native";
import * as Notifications from "expo-notifications";
import Svg, { Circle, Defs, Line, LinearGradient, Path, Stop, Text as SvgText } from "react-native-svg";
import {
    createBackupFile,
    importBackupFromUri,
    getPriceForDate,
    getTodayString,
    loadDayLog,
    loadMonthLog,
    loadSettings,
    saveDayLog,
    saveSettings,
} from "./storage";

LogBox.ignoreLogs([
    "expo-notifications: Android Push notifications (remote notifications) functionality provided by expo-notifications was removed from Expo Go",
]);
Notifications.setNotificationHandler({
    handleNotification: async () => ({
        shouldPlaySound: true,
        shouldSetBadge: false,
        shouldShowBanner: true,
        shouldShowList: true,
    }),
});

const WEEK_DAYS = ["일", "월", "화", "수", "목", "금", "토"];
const STATS_RANGES = [
    { key: "7d", label: "7일" },
    { key: "30d", label: "30일" },
    { key: "12m", label: "12개월" },
];
const STATS_METRICS = [
    { key: "qty", label: "음주량" },
    { key: "amount", label: "금액" },
];

function pad(n) {
    return String(n).padStart(2, "0");
}

function formatDateKey(date) {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function parseDateKey(dateStr) {
    const [y, m, d] = dateStr.split("-").map(Number);
    return new Date(y, m - 1, d);
}

function getMonthKeyFromDate(date) {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}`;
}

function formatMonthLabel(date) {
    return `${date.getFullYear()}년 ${date.getMonth() + 1}월`;
}

function addDays(dateStr, offset) {
    const date = parseDateKey(dateStr);
    date.setDate(date.getDate() + offset);
    return formatDateKey(date);
}

function createDrinkId(name) {
    return (
        "drink_" +
        name
            .trim()
            .toLowerCase()
            .replace(/\s+/g, "_")
            .replace(/[^a-z0-9가-힣_]/g, "") +
        "_" +
        Date.now()
    );
}

function upsertPricePeriods(periods, nextPrice, effectiveDate) {
    const list = Array.isArray(periods) ? periods.map((x) => ({ ...x })) : [];
    if (list.length === 0) {
        return [{ startDate: null, endDate: null, price: nextPrice }];
    }

    list.sort((a, b) => String(a.startDate).localeCompare(String(b.startDate)));

    const currentIndex = list.findIndex((period) => {
        const startOk = !period.startDate || period.startDate <= effectiveDate;
        const endOk = !period.endDate || effectiveDate <= period.endDate;
        return startOk && endOk;
    });

    if (currentIndex === -1) {
        list.push({ startDate: effectiveDate, endDate: null, price: nextPrice });
        return list.sort((a, b) => String(a.startDate).localeCompare(String(b.startDate)));
    }

    const current = list[currentIndex];

    if (Number(current.price) === Number(nextPrice)) {
        return list;
    }

    if (current.startDate === effectiveDate) {
        list[currentIndex] = { ...current, price: nextPrice };
        return list;
    }

    list[currentIndex] = {
        ...current,
        endDate: addDays(effectiveDate, -1),
    };

    list.push({
        startDate: effectiveDate,
        endDate: null,
        price: nextPrice,
    });

    return list.sort((a, b) => String(a.startDate).localeCompare(String(b.startDate)));
}

function buildCalendarCells(monthDate) {
    const year = monthDate.getFullYear();
    const month = monthDate.getMonth();

    const firstDate = new Date(year, month, 1);
    const firstDay = firstDate.getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const prevMonthDays = new Date(year, month, 0).getDate();

    const cells = [];

    for (let i = 0; i < 42; i += 1) {
        const relativeDay = i - firstDay + 1;
        let cellDate;

        if (relativeDay < 1) {
            cellDate = new Date(year, month - 1, prevMonthDays + relativeDay);
        } else if (relativeDay > daysInMonth) {
            cellDate = new Date(year, month + 1, relativeDay - daysInMonth);
        } else {
            cellDate = new Date(year, month, relativeDay);
        }

        cells.push({
            dateStr: formatDateKey(cellDate),
            day: cellDate.getDate(),
            inCurrentMonth: cellDate.getMonth() === month,
        });
    }

    return cells;
}

function sumDayQty(dayLog) {
    return Object.values(dayLog || {}).reduce((sum, qty) => sum + (Number(qty) || 0), 0);
}

function summarizeMonth(monthLog, drinks) {
    const drinkMap = new Map((drinks || []).map((drink) => [drink.id, drink]));
    const totals = {};
    let totalAmount = 0;

    Object.entries(monthLog || {}).forEach(([dateStr, dayLog]) => {
        Object.entries(dayLog || {}).forEach(([drinkId, qtyRaw]) => {
            const qty = Number(qtyRaw) || 0;
            if (qty <= 0) return;

            const drink = drinkMap.get(drinkId);
            const name = drink?.name || drinkId;
            const price = getPriceForDate(drink, dateStr);

            if (!totals[drinkId]) {
                totals[drinkId] = {
                    id: drinkId,
                    name,
                    qty: 0,
                    amount: 0,
                };
            }

            totals[drinkId].qty += qty;
            totals[drinkId].amount += qty * price;
            totalAmount += qty * price;
        });
    });

    return {
        items: Object.values(totals).sort((a, b) => a.name.localeCompare(b.name, "ko")),
        totalAmount,
    };
}

function getWeekDates(dateStr) {
    const date = parseDateKey(dateStr);
    const day = date.getDay();
    const diffToMonday = day === 0 ? -6 : 1 - day;

    const monday = new Date(date);
    monday.setDate(date.getDate() + diffToMonday);

    return Array.from({ length: 7 }, (_, index) => {
        const current = new Date(monday);
        current.setDate(monday.getDate() + index);
        return formatDateKey(current);
    });
}

function getRecentDateStrings(count, baseDateStr) {
    const baseDate = parseDateKey(baseDateStr);
    return Array.from({ length: count }, (_, index) => {
        const current = new Date(baseDate);
        current.setDate(baseDate.getDate() - (count - 1 - index));
        return formatDateKey(current);
    });
}

function getRecentMonthKeys(count, baseDateStr) {
    const baseDate = parseDateKey(baseDateStr);
    return Array.from({ length: count }, (_, index) => {
        const current = new Date(baseDate.getFullYear(), baseDate.getMonth() - (count - 1 - index), 1);
        return getMonthKeyFromDate(current);
    });
}

function buildLinePath(points) {
    if (!points.length) return "";
    return points.map((point, index) => `${index === 0 ? "M" : "L"} ${point.x} ${point.y}`).join(" ");
}

function buildAreaPath(points, baselineY) {
    if (!points.length) return "";
    return [
        `M ${points[0].x} ${baselineY}`,
        ...points.map((point) => `L ${point.x} ${point.y}`),
        `L ${points[points.length - 1].x} ${baselineY}`,
        "Z",
    ].join(" ");
}

function formatMetricValue(value, metric) {
    if (metric === "amount") {
        return `${Number(value || 0).toLocaleString()}원`;
    }
    return `${Number(value || 0).toLocaleString()}개`;
}

function StatsLineChart({ data, metric }) {
    const chartWidth = Math.max(Dimensions.get("window").width - 78, 280);
    const chartHeight = 220;
    const top = 18;
    const bottom = 40;
    const left = 12;
    const right = 12;
    const drawWidth = chartWidth - left - right;
    const drawHeight = chartHeight - top - bottom;
    const baselineY = top + drawHeight;
    const rawMaxValue = Math.max(...data.map((item) => Number(item.value || 0)), 0);
    const maxValue = rawMaxValue === 0 ? 1 : rawMaxValue;

    const points = data.map((item, index) => {
        const x = data.length === 1 ? left + drawWidth / 2 : left + (drawWidth / (data.length - 1)) * index;

        const y = baselineY - (Number(item.value || 0) / maxValue) * drawHeight;

        return {
            ...item,
            x,
            y,
        };
    });

    const linePath = buildLinePath(points);
    const areaPath = buildAreaPath(points, baselineY);
    const labelStep = data.length > 12 ? Math.ceil(data.length / 6) : 1;

    return (
        <View style={styles.chartOuter}>
            <Svg width={chartWidth} height={chartHeight}>
                <Defs>
                    <LinearGradient id="chartFill" x1="0" y1="0" x2="0" y2="1">
                        <Stop offset="0%" stopColor="#ff8fbd" stopOpacity="0.35" />
                        <Stop offset="100%" stopColor="#ff8fbd" stopOpacity="0.03" />
                    </LinearGradient>
                </Defs>

                {[0, 0.25, 0.5, 0.75, 1].map((ratio) => {
                    const y = top + drawHeight * ratio;
                    return (
                        <Line
                            key={ratio}
                            x1={left}
                            y1={y}
                            x2={chartWidth - right}
                            y2={y}
                            stroke="#f4dce8"
                            strokeWidth="1"
                        />
                    );
                })}

                {!!areaPath && <Path d={areaPath} fill="url(#chartFill)" />}
                {!!linePath && (
                    <Path
                        d={linePath}
                        fill="none"
                        stroke="#ff72a7"
                        strokeWidth="3"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                    />
                )}

                {points.map((point) => (
                    <Circle
                        key={`${point.label}-${point.x}`}
                        cx={point.x}
                        cy={point.y}
                        r="4"
                        fill="#ffffff"
                        stroke="#ff72a7"
                        strokeWidth="2.5"
                    />
                ))}

                {points.map((point, index) => {
                    if (index % labelStep !== 0 && index !== points.length - 1) return null;
                    return (
                        <SvgText
                            key={`${point.label}-label`}
                            x={point.x}
                            y={chartHeight - 10}
                            fontSize="10"
                            fill="#9c6f86"
                            textAnchor="middle"
                        >
                            {point.label}
                        </SvgText>
                    );
                })}

                <SvgText x={left} y={12} fontSize="10" fill="#a0778d">
                    {formatMetricValue(rawMaxValue, metric)}
                </SvgText>
            </Svg>
        </View>
    );
}

export default function App() {
    const today = getTodayString();

    const [tab, setTab] = useState("home");
    const [loading, setLoading] = useState(true);

    const [settings, setSettings] = useState({ drinks: [] });
    const [drinkForms, setDrinkForms] = useState([]);
    const [backupBusy, setBackupBusy] = useState(false);

    const [selectedMonth, setSelectedMonth] = useState(parseDateKey(today));
    const [selectedDate, setSelectedDate] = useState(today);

    const [monthLog, setMonthLog] = useState({});
    const [dayDraft, setDayDraft] = useState({});

    const [statsRange, setStatsRange] = useState("30d");
    const [statsMetric, setStatsMetric] = useState("qty");
    const [statsData, setStatsData] = useState([]);
    const [statsLoading, setStatsLoading] = useState(false);

    const monthKey = getMonthKeyFromDate(selectedMonth);
    const calendarCells = useMemo(() => buildCalendarCells(selectedMonth), [selectedMonth]);

    const activeDrinks = useMemo(() => (settings.drinks || []).filter((drink) => !drink.archived), [settings]);

    const monthlySummary = useMemo(() => summarizeMonth(monthLog, settings.drinks || []), [monthLog, settings]);

    const statsSummary = useMemo(() => {
        const values = statsData.map((item) => Number(item.value || 0));
        const total = values.reduce((sum, value) => sum + value, 0);
        const average = values.length ? total / values.length : 0;
        const max = values.length ? Math.max(...values) : 0;
        const maxIndex = values.findIndex((value) => value === max);

        return {
            total,
            average,
            max,
            maxLabel: maxIndex >= 0 ? statsData[maxIndex]?.label : "-",
        };
    }, [statsData]);

    useEffect(() => {
        initialize();
    }, []);

    useEffect(() => {
        const forms = (settings.drinks || [])
            .filter((drink) => !drink.archived)
            .map((drink) => ({
                id: drink.id,
                name: drink.name,
                price: String(getPriceForDate(drink, today) || ""),
            }));

        setDrinkForms(forms);
    }, [settings, today]);

    useEffect(() => {
        if (!loading) {
            loadCurrentMonth();
        }
    }, [monthKey, loading]);

    useEffect(() => {
        if (!loading && tab === "stats") {
            loadStatsData();
        }
    }, [loading, tab, statsRange, statsMetric, settings, today]);

    useEffect(() => {
        if (selectedDate.slice(0, 7) !== monthKey) {
            setSelectedDate(`${monthKey}-01`);
        }
    }, [monthKey, selectedDate]);

    useEffect(() => {
        setDayDraft(monthLog[selectedDate] || {});
    }, [selectedDate, monthLog]);

    async function initialize() {
        try {
            const [loadedSettings] = await Promise.all([loadSettings(), setupNotifications()]);
            setSettings(loadedSettings);
        } catch (error) {
            console.error(error);
            Alert.alert("오류", "초기 데이터를 불러오지 못했습니다.");
        } finally {
            setLoading(false);
        }
    }

    async function setupNotifications() {
        try {
            if (Platform.OS === "android") {
                await Notifications.setNotificationChannelAsync("drink-warning", {
                    name: "음주 경고",
                    importance: Notifications.AndroidImportance.HIGH,
                    vibrationPattern: [0, 250, 250, 250],
                    lightColor: "#FF77AA",
                });
            }

            const current = await Notifications.getPermissionsAsync();
            let status = current.status;

            if (status !== "granted") {
                const requested = await Notifications.requestPermissionsAsync();
                status = requested.status;
            }

            return status === "granted";
        } catch (error) {
            console.error("notification setup error", error);
            return false;
        }
    }

    async function loadCurrentMonth() {
        try {
            const data = await loadMonthLog(monthKey);
            setMonthLog(data);
        } catch (error) {
            console.error(error);
            Alert.alert("오류", "월별 로그를 불러오지 못했습니다.");
        }
    }

    async function loadStatsData() {
        try {
            setStatsLoading(true);

            const drinkMap = new Map((settings.drinks || []).map((drink) => [drink.id, drink]));

            if (statsRange === "12m") {
                const months = getRecentMonthKeys(12, today);
                const monthLogs = await Promise.all(months.map((key) => loadMonthLog(key)));

                const data = months.map((key, index) => ({
                    label: `${Number(key.slice(5))}월`,
                    value: computeMonthMetric(key, monthLogs[index], drinkMap, statsMetric),
                }));

                setStatsData(data);
                return;
            }

            const count = statsRange === "7d" ? 7 : 30;
            const dates = getRecentDateStrings(count, today);
            const monthKeys = [...new Set(dates.map((dateStr) => dateStr.slice(0, 7)))];
            const monthLogs = await Promise.all(monthKeys.map((key) => loadMonthLog(key)));
            const monthLogMap = {};

            monthKeys.forEach((key, index) => {
                monthLogMap[key] = monthLogs[index] || {};
            });

            const data = dates.map((dateStr) => ({
                label:
                    statsRange === "7d"
                        ? `${Number(dateStr.slice(5, 7))}/${Number(dateStr.slice(8, 10))}`
                        : `${Number(dateStr.slice(8, 10))}`,
                value: computeDayMetric(
                    dateStr,
                    monthLogMap[dateStr.slice(0, 7)]?.[dateStr] || {},
                    drinkMap,
                    statsMetric,
                ),
            }));

            setStatsData(data);
        } catch (error) {
            console.error(error);
            Alert.alert("오류", "그래프 데이터를 불러오지 못했습니다.");
        } finally {
            setStatsLoading(false);
        }
    }

    function computeDayMetric(dateStr, dayLog, drinkMap, metric) {
        let qtyTotal = 0;
        let amountTotal = 0;

        Object.entries(dayLog || {}).forEach(([drinkId, qtyRaw]) => {
            const qty = Number(qtyRaw) || 0;
            if (qty <= 0) return;

            qtyTotal += qty;

            const drink = drinkMap.get(drinkId);
            const price = getPriceForDate(drink, dateStr);
            amountTotal += qty * price;
        });

        return metric === "amount" ? amountTotal : qtyTotal;
    }

    function computeMonthMetric(monthKeyValue, targetMonthLog, drinkMap, metric) {
        return Object.entries(targetMonthLog || {}).reduce((sum, [dateStr, dayLog]) => {
            if (!dateStr.startsWith(monthKeyValue)) return sum;
            return sum + computeDayMetric(dateStr, dayLog, drinkMap, metric);
        }, 0);
    }

    function moveMonth(offset) {
        const next = new Date(selectedMonth.getFullYear(), selectedMonth.getMonth() + offset, 1);
        setSelectedMonth(next);
    }

    function selectDate(dateStr) {
        setSelectedDate(dateStr);

        if (dateStr.slice(0, 7) !== monthKey) {
            setSelectedMonth(parseDateKey(`${dateStr.slice(0, 7)}-01`));
        }
    }

    function changeQty(drinkId, delta) {
        setDayDraft((prev) => {
            const current = Number(prev[drinkId] || 0);
            const next = Math.max(0, current + delta);

            if (next === 0) {
                const copied = { ...prev };
                delete copied[drinkId];
                return copied;
            }

            return {
                ...prev,
                [drinkId]: next,
            };
        });
    }

    async function cancelWeekWarning(weekKey) {
        try {
            const scheduled = await Notifications.getAllScheduledNotificationsAsync();
            const targets = scheduled.filter(
                (item) => item?.content?.data?.type === "drink-warning" && item?.content?.data?.weekKey === weekKey,
            );

            await Promise.all(targets.map((item) => Notifications.cancelScheduledNotificationAsync(item.identifier)));
        } catch (error) {
            console.error("cancel warning error", error);
        }
    }

    async function syncWeeklyDrinkWarning(referenceDate) {
        try {
            const weekDates = getWeekDates(referenceDate);
            const weekKey = `${weekDates[0]}~${weekDates[6]}`;

            await cancelWeekWarning(weekKey);

            const weekLogs = await Promise.all(weekDates.map((dateStr) => loadDayLog(dateStr)));
            const drinkingDates = weekDates.filter((dateStr, index) => sumDayQty(weekLogs[index]) > 0);

            if (drinkingDates.length < 3) {
                return "cleared";
            }

            const lastDrinkDate = drinkingDates[drinkingDates.length - 1];

            const triggerDate = parseDateKey(addDays(lastDrinkDate, 1));
            triggerDate.setHours(17, 0, 0, 0);

            if (triggerDate.getTime() <= Date.now()) {
                return "none";
            }

            await Notifications.scheduleNotificationAsync({
                content: {
                    title: "주력",
                    body: "그만 좀 마셔라",
                    data: {
                        type: "drink-warning",
                        weekKey,
                        lastDrinkDate,
                    },
                },
                trigger: {
                    type: Notifications.SchedulableTriggerInputTypes.DATE,
                    date: triggerDate,
                    ...(Platform.OS === "android" ? { channelId: "drink-warning" } : {}),
                },
            });

            return "scheduled";
        } catch (error) {
            console.error("schedule weekly warning error", error);
            return "none";
        }
    }

    async function handleSaveDay() {
        try {
            const updatedMonthLog = await saveDayLog(selectedDate, dayDraft);
            setMonthLog(updatedMonthLog);

            const warningStatus = await syncWeeklyDrinkWarning(selectedDate);

            if (warningStatus === "scheduled") {
                Alert.alert("저장 완료", `${selectedDate} 기록이 저장되었어요.\n내일 오후 5시 경고 알림도 예약했어요.`);
                return;
            }

            Alert.alert("저장 완료", `${selectedDate} 기록이 저장되었어요.`);
        } catch (error) {
            console.error(error);
            Alert.alert("오류", "일별 기록 저장에 실패했습니다.");
        }
    }

    function updateDrinkForm(index, field, value) {
        setDrinkForms((prev) => prev.map((item, idx) => (idx === index ? { ...item, [field]: value } : item)));
    }

    function addDrinkForm() {
        setDrinkForms((prev) => [...prev, { id: null, name: "", price: "" }]);
    }

    function removeDrinkForm(index) {
        setDrinkForms((prev) => prev.filter((_, idx) => idx !== index));
    }

    async function handleSaveSettings() {
        try {
            const effectiveDate = getTodayString();

            const cleanedForms = drinkForms
                .map((item) => ({
                    id: item.id,
                    name: String(item.name || "").trim(),
                    price: Number(String(item.price || "").replace(/,/g, "")),
                }))
                .filter((item) => item.name && item.price > 0);

            if (cleanedForms.length === 0) {
                Alert.alert("확인", "최소 1개의 술 정보를 입력해주세요.");
                return;
            }

            const originalById = new Map((settings.drinks || []).map((drink) => [drink.id, drink]));
            const activeIds = new Set();

            const updatedActiveDrinks = cleanedForms.map((form) => {
                if (form.id && originalById.has(form.id)) {
                    activeIds.add(form.id);
                    const original = originalById.get(form.id);

                    return {
                        ...original,
                        name: form.name,
                        archived: false,
                        prices: upsertPricePeriods(original.prices, form.price, effectiveDate),
                    };
                }

                const newId = createDrinkId(form.name);
                activeIds.add(newId);

                return {
                    id: newId,
                    name: form.name,
                    archived: false,
                    prices: [{ startDate: null, endDate: null, price: form.price }],
                };
            });

            const archivedDrinks = (settings.drinks || [])
                .filter((drink) => !activeIds.has(drink.id))
                .map((drink) => ({ ...drink, archived: true }));

            const nextSettings = {
                drinks: [...updatedActiveDrinks, ...archivedDrinks],
            };

            const saved = await saveSettings(nextSettings);
            setSettings(saved);

            Alert.alert("저장 완료", "기준 정보가 저장되었어요.");
        } catch (error) {
            console.error(error);
            Alert.alert("오류", "기준 정보 저장에 실패했습니다.");
        }
    }

    async function handleExportBackup() {
        try {
            setBackupBusy(true);

            const fileUri = await createBackupFile();
            const canShare = await Sharing.isAvailableAsync();

            if (!canShare) {
                Alert.alert("안내", "이 환경에서는 공유 기능을 사용할 수 없어요.");
                return;
            }

            await Sharing.shareAsync(fileUri, {
                mimeType: "application/json",
                dialogTitle: "주력 백업 파일 내보내기",
                UTI: "public.json",
            });
        } catch (error) {
            console.error(error);
            Alert.alert("오류", "백업 파일 내보내기에 실패했습니다.");
        } finally {
            setBackupBusy(false);
        }
    }

    function confirmImportBackup() {
        Alert.alert("백업 가져오기", "가져오기를 하면 현재 데이터가 백업 파일 내용으로 교체됩니다.\n계속할까요?", [
            { text: "취소", style: "cancel" },
            {
                text: "가져오기",
                style: "destructive",
                onPress: () => {
                    handleImportBackup();
                },
            },
        ]);
    }

    async function handleImportBackup() {
        try {
            setBackupBusy(true);

            const result = await DocumentPicker.getDocumentAsync({
                type: ["application/json", "text/json", "*/*"],
                copyToCacheDirectory: true,
                multiple: false,
            });

            if (result.canceled) {
                return;
            }

            const asset = result.assets?.[0];
            if (!asset?.uri) {
                Alert.alert("오류", "선택한 파일을 읽을 수 없습니다.");
                return;
            }

            await importBackupFromUri(asset.uri);

            const loadedSettings = await loadSettings();
            const loadedMonthLog = await loadMonthLog(monthKey);

            setSettings(loadedSettings);
            setMonthLog(loadedMonthLog);

            Alert.alert("가져오기 완료", "백업 데이터를 불러왔습니다.");
        } catch (error) {
            console.error(error);

            if (error?.message === "backup_invalid" || error?.message === "backup_parse_failed") {
                Alert.alert("오류", "올바른 주력 백업 파일이 아닙니다.");
                return;
            }

            Alert.alert("오류", "백업 가져오기에 실패했습니다.");
        } finally {
            setBackupBusy(false);
        }
    }

    function renderSummaryCard() {
        return (
            <View style={[styles.card, styles.summaryCard]}>
                <View style={styles.sectionHeader}>
                    <Text style={styles.sectionEmoji}>🍸</Text>
                    <View>
                        <Text style={styles.cardTitle}>이번 달 주력</Text>
                        <Text style={styles.cardSubTitle}>이번 달 마신 술과 금액을 한눈에 볼 수 있어요</Text>
                    </View>
                </View>

                {monthlySummary.items.length === 0 ? (
                    <View style={styles.emptyWrap}>
                        <Text style={styles.emptyEmoji}>🫧</Text>
                        <Text style={styles.emptyText}>이번 달 저장된 음주 기록이 아직 없어요.</Text>
                    </View>
                ) : (
                    <>
                        <View style={styles.summaryChipWrap}>
                            {monthlySummary.items.map((item) => (
                                <View key={item.id} style={styles.summaryChip}>
                                    <Text style={styles.summaryChipName}>{item.name}</Text>
                                    <Text style={styles.summaryChipQty}>{item.qty}개</Text>
                                    <Text style={styles.summaryChipAmount}>{item.amount.toLocaleString()}원</Text>
                                </View>
                            ))}
                        </View>

                        <View style={styles.totalAmountBox}>
                            <Text style={styles.totalAmountLabel}>이번 달 총 금액</Text>
                            <Text style={styles.totalAmountValue}>{monthlySummary.totalAmount.toLocaleString()}원</Text>
                        </View>
                    </>
                )}
            </View>
        );
    }

    function renderHome() {
        return (
            <ScrollView contentContainerStyle={styles.content}>
                {renderSummaryCard()}

                <View style={[styles.card, styles.calendarCard]}>
                    <View style={styles.sectionHeader}>
                        <Text style={styles.sectionEmoji}>🗓️</Text>
                        <View>
                            <Text style={styles.cardTitle}>달력</Text>
                            <Text style={styles.cardSubTitle}>날짜를 눌러 그날의 음주량을 기록해요</Text>
                        </View>
                    </View>

                    <View style={styles.monthHeader}>
                        <Pressable style={styles.monthButton} onPress={() => moveMonth(-1)}>
                            <Text style={styles.monthButtonText}>{"<"}</Text>
                        </Pressable>

                        <Text style={styles.monthTitle}>{formatMonthLabel(selectedMonth)}</Text>

                        <Pressable style={styles.monthButton} onPress={() => moveMonth(1)}>
                            <Text style={styles.monthButtonText}>{">"}</Text>
                        </Pressable>
                    </View>

                    <View style={styles.weekRow}>
                        {WEEK_DAYS.map((day) => (
                            <Text key={day} style={styles.weekCell}>
                                {day}
                            </Text>
                        ))}
                    </View>

                    <View style={styles.calendarGrid}>
                        {calendarCells.map((cell) => {
                            const isSelected = cell.dateStr === selectedDate;
                            const isToday = cell.dateStr === today;
                            const dayLog = monthLog[cell.dateStr] || {};
                            const dayCount = sumDayQty(dayLog);

                            return (
                                <Pressable
                                    key={cell.dateStr}
                                    style={[
                                        styles.dayCell,
                                        !cell.inCurrentMonth && styles.dayCellMuted,
                                        isToday && styles.dayCellToday,
                                        isSelected && styles.dayCellSelected,
                                    ]}
                                    onPress={() => selectDate(cell.dateStr)}
                                >
                                    <Text
                                        style={[
                                            styles.dayNumber,
                                            !cell.inCurrentMonth && styles.dayNumberMuted,
                                            isToday && styles.dayNumberToday,
                                            isSelected && styles.dayNumberSelected,
                                        ]}
                                    >
                                        {cell.day}
                                    </Text>

                                    {dayCount > 0 && (
                                        <View style={[styles.dayBadge, isSelected && styles.dayBadgeSelected]}>
                                            <Text
                                                style={[styles.dayBadgeText, isSelected && styles.dayBadgeTextSelected]}
                                            >
                                                {dayCount}
                                            </Text>
                                        </View>
                                    )}
                                </Pressable>
                            );
                        })}
                    </View>
                </View>

                <View style={[styles.card, styles.recordCard]}>
                    <View style={styles.sectionHeader}>
                        <Text style={styles.sectionEmoji}>🍶</Text>
                        <View>
                            <Text style={styles.cardTitle}>선택한 날짜 기록</Text>
                            <Text style={styles.cardSubTitle}>{selectedDate}</Text>
                        </View>
                    </View>

                    {activeDrinks.length === 0 ? (
                        <View style={styles.emptyWrap}>
                            <Text style={styles.emptyEmoji}>🥲</Text>
                            <Text style={styles.emptyText}>먼저 기준 정보에서 술을 등록해주세요.</Text>
                        </View>
                    ) : (
                        activeDrinks.map((drink) => {
                            const qty = Number(dayDraft[drink.id] || 0);
                            const price = getPriceForDate(drink, selectedDate);

                            return (
                                <View key={drink.id} style={styles.drinkRow}>
                                    <View style={styles.drinkInfo}>
                                        <Text style={styles.drinkName}>{drink.name}</Text>
                                        <Text style={styles.drinkPrice}>{price.toLocaleString()}원</Text>
                                    </View>

                                    <View style={styles.counterWrap}>
                                        <Pressable
                                            style={styles.counterButtonMinus}
                                            onPress={() => changeQty(drink.id, -1)}
                                        >
                                            <Text style={styles.counterButtonText}>-</Text>
                                        </Pressable>

                                        <Text style={styles.counterValue}>{qty}</Text>

                                        <Pressable
                                            style={styles.counterButtonPlus}
                                            onPress={() => changeQty(drink.id, 1)}
                                        >
                                            <Text style={styles.counterButtonText}>+</Text>
                                        </Pressable>
                                    </View>
                                </View>
                            );
                        })
                    )}

                    <Pressable style={styles.primaryButton} onPress={handleSaveDay}>
                        <Text style={styles.primaryButtonText}>이 날짜 기록 저장</Text>
                    </Pressable>
                </View>
            </ScrollView>
        );
    }

    function renderSettings() {
        return (
            <ScrollView contentContainerStyle={styles.content}>
                <View style={[styles.card, styles.settingsCard]}>
                    <View style={styles.sectionHeader}>
                        <Text style={styles.sectionEmoji}>💖</Text>
                        <View>
                            <Text style={styles.cardTitle}>디폴트 술값 세팅</Text>
                            <Text style={styles.cardSubTitle}>이름과 가격을 예쁘게 정리해둘 수 있어요</Text>
                        </View>
                    </View>

                    {drinkForms.map((item, index) => (
                        <View key={item.id || `new-${index}`} style={styles.formRow}>
                            <TextInput
                                style={[styles.input, styles.nameInput]}
                                placeholder="술 이름"
                                placeholderTextColor="#b7a8b1"
                                value={item.name}
                                onChangeText={(text) => updateDrinkForm(index, "name", text)}
                            />

                            <TextInput
                                style={[styles.input, styles.priceInput]}
                                placeholder="가격"
                                placeholderTextColor="#b7a8b1"
                                keyboardType="numeric"
                                value={item.price}
                                onChangeText={(text) => updateDrinkForm(index, "price", text.replace(/[^0-9]/g, ""))}
                            />

                            <Pressable style={styles.deleteButton} onPress={() => removeDrinkForm(index)}>
                                <Text style={styles.deleteButtonText}>✕</Text>
                            </Pressable>
                        </View>
                    ))}

                    <Pressable style={styles.secondaryButton} onPress={addDrinkForm}>
                        <Text style={styles.secondaryButtonText}>+ 술 추가</Text>
                    </Pressable>

                    <Pressable style={styles.primaryButton} onPress={handleSaveSettings}>
                        <Text style={styles.primaryButtonText}>기준 정보 저장</Text>
                    </Pressable>

                    <Text style={styles.helpText}>가격을 바꾸면 오늘 날짜부터 새 가격으로 관리돼요.</Text>

                    <View style={styles.backupSection}>
                        <Text style={styles.backupTitle}>데이터 백업 / 복원</Text>
                        <Text style={styles.backupDesc}>스마트폰을 바꾸거나 데이터를 옮길 때 사용할 수 있어요.</Text>

                        <View style={styles.backupRow}>
                            <Pressable
                                style={[styles.backupButton, styles.backupExportButton]}
                                onPress={handleExportBackup}
                                disabled={backupBusy}
                            >
                                <Text style={styles.backupButtonText}>
                                    {backupBusy ? "처리 중..." : "백업 내보내기"}
                                </Text>
                            </Pressable>

                            <Pressable
                                style={[styles.backupButton, styles.backupImportButton]}
                                onPress={confirmImportBackup}
                                disabled={backupBusy}
                            >
                                <Text style={styles.backupButtonText}>
                                    {backupBusy ? "처리 중..." : "백업 가져오기"}
                                </Text>
                            </Pressable>
                        </View>
                    </View>
                </View>
            </ScrollView>
        );
    }

    function renderStats() {
        return (
            <ScrollView contentContainerStyle={styles.content}>
                <View style={[styles.card, styles.statsCard]}>
                    <View style={styles.sectionHeader}>
                        <Text style={styles.sectionEmoji}>📈</Text>
                        <View>
                            <Text style={styles.cardTitle}>기간별 음주 현황 그래프</Text>
                            <Text style={styles.cardSubTitle}>최근 기록을 기간별로 살펴볼 수 있어요</Text>
                        </View>
                    </View>

                    <Text style={styles.filterTitle}>기간</Text>
                    <View style={styles.filterRow}>
                        {STATS_RANGES.map((item) => (
                            <Pressable
                                key={item.key}
                                style={[styles.filterChip, statsRange === item.key && styles.filterChipActive]}
                                onPress={() => setStatsRange(item.key)}
                            >
                                <Text
                                    style={[
                                        styles.filterChipText,
                                        statsRange === item.key && styles.filterChipTextActive,
                                    ]}
                                >
                                    {item.label}
                                </Text>
                            </Pressable>
                        ))}
                    </View>

                    <Text style={styles.filterTitle}>기준</Text>
                    <View style={styles.filterRow}>
                        {STATS_METRICS.map((item) => (
                            <Pressable
                                key={item.key}
                                style={[styles.filterChip, statsMetric === item.key && styles.filterChipActive]}
                                onPress={() => setStatsMetric(item.key)}
                            >
                                <Text
                                    style={[
                                        styles.filterChipText,
                                        statsMetric === item.key && styles.filterChipTextActive,
                                    ]}
                                >
                                    {item.label}
                                </Text>
                            </Pressable>
                        ))}
                    </View>

                    {statsLoading ? (
                        <View style={styles.emptyWrap}>
                            <Text style={styles.emptyEmoji}>⏳</Text>
                            <Text style={styles.emptyText}>그래프를 불러오는 중이에요.</Text>
                        </View>
                    ) : (
                        <>
                            <StatsLineChart data={statsData} metric={statsMetric} />

                            <View style={styles.statsSummaryRow}>
                                <View style={styles.statsMiniCard}>
                                    <Text style={styles.statsMiniTitle}>총합</Text>
                                    <Text style={styles.statsMiniValue}>
                                        {formatMetricValue(statsSummary.total, statsMetric)}
                                    </Text>
                                </View>

                                <View style={styles.statsMiniCard}>
                                    <Text style={styles.statsMiniTitle}>평균</Text>
                                    <Text style={styles.statsMiniValue}>
                                        {formatMetricValue(Math.round(statsSummary.average), statsMetric)}
                                    </Text>
                                </View>

                                <View style={styles.statsMiniCard}>
                                    <Text style={styles.statsMiniTitle}>최고</Text>
                                    <Text style={styles.statsMiniValue}>
                                        {formatMetricValue(statsSummary.max, statsMetric)}
                                    </Text>
                                    <Text style={styles.statsMiniSub}>{statsSummary.maxLabel}</Text>
                                </View>
                            </View>
                        </>
                    )}
                </View>
            </ScrollView>
        );
    }

    return (
        <SafeAreaView style={styles.container}>
            <View style={styles.header}>
                <Text style={styles.headerEyebrow}>my little drinking diary</Text>
                <Text style={styles.headerTitle}>주력 (酒曆)</Text>
            </View>

            <View style={styles.body}>
                {tab === "home" && renderHome()}
                {tab === "settings" && renderSettings()}
                {tab === "stats" && renderStats()}
            </View>

            <View style={styles.tabBar}>
                <Pressable
                    style={[styles.tabButton, tab === "home" && styles.tabButtonActive]}
                    onPress={() => setTab("home")}
                >
                    <Text style={styles.tabIcon}>🗓️</Text>
                    <Text style={[styles.tabButtonText, tab === "home" && styles.tabButtonTextActive]}>달력</Text>
                </Pressable>

                <Pressable
                    style={[styles.tabButton, tab === "settings" && styles.tabButtonActive]}
                    onPress={() => setTab("settings")}
                >
                    <Text style={styles.tabIcon}>💖</Text>
                    <Text style={[styles.tabButtonText, tab === "settings" && styles.tabButtonTextActive]}>
                        기준정보
                    </Text>
                </Pressable>

                <Pressable
                    style={[styles.tabButton, tab === "stats" && styles.tabButtonActive]}
                    onPress={() => setTab("stats")}
                >
                    <Text style={styles.tabIcon}>📊</Text>
                    <Text style={[styles.tabButtonText, tab === "stats" && styles.tabButtonTextActive]}>그래프</Text>
                </Pressable>
            </View>
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    container: {
        flex: 1,
        backgroundColor: "#fff7fb",
    },
    header: {
        paddingHorizontal: 20,
        paddingTop: 10,
        paddingBottom: 16,
        backgroundColor: "#fffdfd",
        borderBottomWidth: 1,
        borderBottomColor: "#f3d9e7",
    },
    headerEyebrow: {
        fontSize: 11,
        color: "#b47ea0",
        letterSpacing: 1,
        textTransform: "uppercase",
        marginBottom: 4,
    },
    headerTitle: {
        fontSize: 26,
        fontWeight: "800",
        color: "#5c3556",
    },
    body: {
        flex: 1,
    },
    content: {
        padding: 16,
        paddingBottom: 28,
    },
    card: {
        backgroundColor: "#ffffff",
        borderRadius: 24,
        padding: 18,
        marginBottom: 16,
        borderWidth: 1,
        borderColor: "#f0dfe8",
        shadowColor: "#d8b8c8",
        shadowOpacity: 0.15,
        shadowRadius: 10,
        shadowOffset: { width: 0, height: 4 },
        elevation: 2,
    },
    summaryCard: {
        backgroundColor: "#fffafd",
    },
    calendarCard: {
        backgroundColor: "#ffffff",
    },
    recordCard: {
        backgroundColor: "#fffdf8",
    },
    settingsCard: {
        backgroundColor: "#fcfbff",
    },
    statsCard: {
        backgroundColor: "#fffdfd",
    },
    sectionHeader: {
        flexDirection: "row",
        alignItems: "flex-start",
        marginBottom: 14,
    },
    sectionEmoji: {
        fontSize: 22,
        marginRight: 10,
        marginTop: 1,
    },
    cardTitle: {
        fontSize: 18,
        fontWeight: "800",
        color: "#5a344f",
        marginBottom: 4,
    },
    cardSubTitle: {
        fontSize: 13,
        color: "#9b738d",
        lineHeight: 18,
    },
    emptyWrap: {
        alignItems: "center",
        justifyContent: "center",
        paddingVertical: 18,
    },
    emptyEmoji: {
        fontSize: 26,
        marginBottom: 8,
    },
    emptyText: {
        fontSize: 14,
        color: "#8f7a85",
        textAlign: "center",
    },
    summaryChipWrap: {
        flexDirection: "row",
        flexWrap: "wrap",
        marginTop: 4,
    },
    summaryChip: {
        width: "48%",
        backgroundColor: "#fff1f7",
        borderRadius: 18,
        paddingVertical: 14,
        paddingHorizontal: 14,
        marginRight: "4%",
        marginBottom: 10,
        borderWidth: 1,
        borderColor: "#ffd6e8",
    },
    summaryChipName: {
        fontSize: 15,
        fontWeight: "700",
        color: "#6e3b5d",
        marginBottom: 4,
    },
    summaryChipQty: {
        fontSize: 13,
        color: "#b05f89",
        marginBottom: 4,
    },
    summaryChipAmount: {
        fontSize: 14,
        fontWeight: "700",
        color: "#ff5d9e",
    },
    totalAmountBox: {
        marginTop: 6,
        backgroundColor: "#fff0c9",
        borderRadius: 18,
        paddingVertical: 14,
        paddingHorizontal: 16,
        borderWidth: 1,
        borderColor: "#ffe29c",
    },
    totalAmountLabel: {
        fontSize: 13,
        color: "#9d7a1f",
        marginBottom: 4,
    },
    totalAmountValue: {
        fontSize: 20,
        fontWeight: "800",
        color: "#8a5f00",
    },
    monthHeader: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        marginBottom: 14,
    },
    monthTitle: {
        fontSize: 18,
        fontWeight: "800",
        color: "#5a344f",
    },
    monthButton: {
        width: 40,
        height: 40,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: "#edd3e3",
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: "#fff5fa",
    },
    monthButtonText: {
        fontSize: 18,
        fontWeight: "800",
        color: "#a15d83",
    },
    weekRow: {
        flexDirection: "row",
        marginBottom: 8,
        backgroundColor: "#fff4f8",
        borderRadius: 14,
        paddingVertical: 8,
    },
    weekCell: {
        width: "14.28%",
        textAlign: "center",
        fontWeight: "700",
        color: "#b06f95",
        fontSize: 13,
    },
    calendarGrid: {
        flexDirection: "row",
        flexWrap: "wrap",
    },
    dayCell: {
        width: "14.28%",
        aspectRatio: 1,
        padding: 4,
        borderRadius: 18,
        alignItems: "center",
        justifyContent: "center",
        marginBottom: 6,
        backgroundColor: "#fffdfd",
    },
    dayCellMuted: {
        opacity: 0.32,
    },
    dayCellToday: {
        backgroundColor: "#fff3da",
        borderWidth: 1,
        borderColor: "#ffd98a",
    },
    dayCellSelected: {
        backgroundColor: "#ff8fbd",
        borderWidth: 0,
    },
    dayNumber: {
        fontSize: 15,
        fontWeight: "700",
        color: "#5b4152",
    },
    dayNumberMuted: {
        color: "#8d7b87",
    },
    dayNumberToday: {
        color: "#9a6a00",
    },
    dayNumberSelected: {
        color: "#ffffff",
    },
    dayBadge: {
        marginTop: 5,
        minWidth: 20,
        height: 20,
        borderRadius: 10,
        backgroundColor: "#ffdce9",
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: 5,
    },
    dayBadgeSelected: {
        backgroundColor: "#ffffff",
    },
    dayBadgeText: {
        color: "#c44b83",
        fontSize: 11,
        fontWeight: "800",
    },
    dayBadgeTextSelected: {
        color: "#ff6da8",
    },
    drinkRow: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        paddingVertical: 12,
        borderBottomWidth: 1,
        borderBottomColor: "#f6e8ef",
    },
    drinkInfo: {
        flex: 1,
        paddingRight: 8,
    },
    drinkName: {
        fontSize: 16,
        fontWeight: "700",
        color: "#5a344f",
    },
    drinkPrice: {
        fontSize: 13,
        color: "#9e758f",
        marginTop: 4,
    },
    counterWrap: {
        flexDirection: "row",
        alignItems: "center",
    },
    counterButtonMinus: {
        width: 40,
        height: 40,
        borderRadius: 14,
        backgroundColor: "#ffe5ef",
        alignItems: "center",
        justifyContent: "center",
        borderWidth: 1,
        borderColor: "#ffd2e2",
    },
    counterButtonPlus: {
        width: 40,
        height: 40,
        borderRadius: 14,
        backgroundColor: "#e5fff5",
        alignItems: "center",
        justifyContent: "center",
        borderWidth: 1,
        borderColor: "#c7f5e2",
    },
    counterButtonText: {
        fontSize: 22,
        fontWeight: "800",
        color: "#7a4e67",
    },
    counterValue: {
        minWidth: 40,
        textAlign: "center",
        fontSize: 19,
        fontWeight: "800",
        color: "#5a344f",
    },
    primaryButton: {
        marginTop: 18,
        backgroundColor: "#ff78aa",
        borderRadius: 16,
        paddingVertical: 15,
        alignItems: "center",
        borderWidth: 1,
        borderColor: "#ff5e9b",
    },
    primaryButtonText: {
        color: "#ffffff",
        fontSize: 15,
        fontWeight: "800",
    },
    secondaryButton: {
        marginTop: 10,
        borderRadius: 16,
        paddingVertical: 14,
        alignItems: "center",
        backgroundColor: "#f3ecff",
        borderWidth: 1,
        borderColor: "#e5d9ff",
    },
    secondaryButtonText: {
        fontSize: 15,
        fontWeight: "800",
        color: "#7b5db2",
    },
    formRow: {
        flexDirection: "row",
        alignItems: "center",
        marginBottom: 10,
    },
    input: {
        height: 48,
        borderWidth: 1,
        borderColor: "#ead9e4",
        borderRadius: 14,
        paddingHorizontal: 12,
        backgroundColor: "#fffdfd",
        color: "#5a344f",
    },
    nameInput: {
        flex: 1,
        marginRight: 8,
    },
    priceInput: {
        width: 110,
        marginRight: 8,
        textAlign: "right",
    },
    deleteButton: {
        width: 44,
        height: 44,
        borderRadius: 14,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: "#fff0f3",
        borderWidth: 1,
        borderColor: "#ffd5df",
    },
    deleteButtonText: {
        fontSize: 15,
        fontWeight: "800",
        color: "#d84f75",
    },
    helpText: {
        marginTop: 12,
        fontSize: 12,
        color: "#9b7a90",
        lineHeight: 18,
    },
    backupSection: {
        marginTop: 18,
        paddingTop: 16,
        borderTopWidth: 1,
        borderTopColor: "#f0dfe8",
    },
    backupTitle: {
        fontSize: 15,
        fontWeight: "800",
        color: "#5a344f",
        marginBottom: 6,
    },
    backupDesc: {
        fontSize: 12,
        color: "#9b7a90",
        lineHeight: 18,
        marginBottom: 12,
    },
    backupRow: {
        flexDirection: "row",
    },
    backupButton: {
        flex: 1,
        borderRadius: 16,
        paddingVertical: 14,
        alignItems: "center",
        justifyContent: "center",
    },
    backupExportButton: {
        backgroundColor: "#ffe9f2",
        borderWidth: 1,
        borderColor: "#ffd0e1",
        marginRight: 8,
    },
    backupImportButton: {
        backgroundColor: "#e9f7ff",
        borderWidth: 1,
        borderColor: "#ccecff",
    },
    backupButtonText: {
        fontSize: 14,
        fontWeight: "800",
        color: "#5a344f",
    },
    filterTitle: {
        fontSize: 13,
        fontWeight: "700",
        color: "#9d728a",
        marginBottom: 8,
        marginTop: 2,
    },
    filterRow: {
        flexDirection: "row",
        flexWrap: "wrap",
        marginBottom: 12,
    },
    filterChip: {
        paddingHorizontal: 14,
        paddingVertical: 10,
        borderRadius: 16,
        backgroundColor: "#fff4f8",
        borderWidth: 1,
        borderColor: "#f0d9e4",
        marginRight: 8,
        marginBottom: 8,
    },
    filterChipActive: {
        backgroundColor: "#ff8fbd",
        borderColor: "#ff8fbd",
    },
    filterChipText: {
        fontSize: 13,
        fontWeight: "800",
        color: "#9f6a86",
    },
    filterChipTextActive: {
        color: "#ffffff",
    },
    chartOuter: {
        marginTop: 2,
        marginBottom: 6,
        alignItems: "center",
    },
    statsSummaryRow: {
        flexDirection: "row",
        marginTop: 10,
    },
    statsMiniCard: {
        flex: 1,
        backgroundColor: "#fff5fa",
        borderRadius: 18,
        borderWidth: 1,
        borderColor: "#f2dce6",
        paddingVertical: 14,
        paddingHorizontal: 12,
        marginRight: 10,
    },
    statsMiniTitle: {
        fontSize: 12,
        color: "#9e7389",
        marginBottom: 6,
    },
    statsMiniValue: {
        fontSize: 15,
        fontWeight: "800",
        color: "#5e3853",
    },
    statsMiniSub: {
        marginTop: 6,
        fontSize: 11,
        color: "#b07a98",
    },
    tabBar: {
        flexDirection: "row",
        backgroundColor: "#fffdfd",
        borderTopWidth: 1,
        borderTopColor: "#f1dce7",
        paddingVertical: 8,
        paddingHorizontal: 8,
    },
    tabButton: {
        flex: 1,
        alignItems: "center",
        paddingVertical: 10,
        borderRadius: 18,
        marginHorizontal: 4,
        backgroundColor: "#fff5fa",
    },
    tabButtonActive: {
        backgroundColor: "#ff8fbd",
    },
    tabIcon: {
        fontSize: 16,
        marginBottom: 3,
    },
    tabButtonText: {
        fontSize: 13,
        fontWeight: "800",
        color: "#9e6a87",
    },
    tabButtonTextActive: {
        color: "#ffffff",
    },
});
