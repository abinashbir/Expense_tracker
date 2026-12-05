import { Ionicons } from '@expo/vector-icons';
import DateTimePicker from '@react-native-community/datetimepicker';
import { useSQLiteContext } from 'expo-sqlite';
import { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useExpenses } from '../context/ExpenseContext';
import { useSettings } from '../context/SettingsContext';
import { useTheme } from '../context/ThemeContext';
import { formatCurrency, formatTransactionDate } from '../utils/formatters';
import { getSmsPermissionStatus, isSmsNativeSupported, requestSmsPermissions } from '../utils/sms/nativeBridge';
import { commitHistoricalImport, scanHistoricalSmsForPreview } from '../utils/sms/smsSync';
import CategoryPicker from './CategoryPicker';
import SmsRationaleModal from './SmsRationaleModal';

const RANGE_OPTIONS = [
  { id: 'current_month', label: 'Current Month' },
  { id: 'last_30_days', label: 'Last 30 Days' },
  { id: 'last_3_months', label: 'Last 3 Months' },
  { id: 'last_6_months', label: 'Last 6 Months' },
  { id: 'all', label: 'All Available' },
  { id: 'custom', label: 'Custom Range' },
];

function computeTimeWindow(rangeId, customStart, customEnd) {
  const now = new Date();
  const endMs = now.getTime();

  if (rangeId === 'current_month') {
    const start = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
    return { sinceTimestampMs: start.getTime(), untilTimestampMs: endMs };
  }
  if (rangeId === 'last_30_days') {
    return { sinceTimestampMs: endMs - 30 * 24 * 60 * 60 * 1000, untilTimestampMs: endMs };
  }
  if (rangeId === 'last_3_months') {
    const start = new Date(now.getFullYear(), now.getMonth() - 3, now.getDate(), 0, 0, 0, 0);
    return { sinceTimestampMs: start.getTime(), untilTimestampMs: endMs };
  }
  if (rangeId === 'last_6_months') {
    const start = new Date(now.getFullYear(), now.getMonth() - 6, now.getDate(), 0, 0, 0, 0);
    return { sinceTimestampMs: start.getTime(), untilTimestampMs: endMs };
  }
  if (rangeId === 'custom') {
    const start = new Date(customStart.getFullYear(), customStart.getMonth(), customStart.getDate(), 0, 0, 0, 0);
    const end = new Date(customEnd.getFullYear(), customEnd.getMonth(), customEnd.getDate(), 23, 59, 59, 999);
    return { sinceTimestampMs: start.getTime(), untilTimestampMs: end.getTime() };
  }
  return { sinceTimestampMs: 0, untilTimestampMs: endMs };
}

function getStatusBadgeInfo(item, theme) {
  if (item.duplicateStatus === 'exact_duplicate') {
    return { text: 'Already Imported', bg: theme.surfaceElevated, fg: theme.textSecondary };
  }
  if (item.duplicateStatus === 'deleted') {
    return { text: 'Previously Deleted', bg: theme.dangerLight, fg: theme.danger };
  }
  if (item.duplicateStatus === 'possible_duplicate') {
    return { text: 'Possible Duplicate', bg: theme.warningLight, fg: theme.warning };
  }
  if (item.parsed.transactionNature === 'refund') {
    return { text: 'Refund', bg: theme.warningLight, fg: theme.warning };
  }
  if (item.parsed.transactionNature === 'reversal') {
    return { text: 'Reversal', bg: theme.warningLight, fg: theme.warning };
  }
  if (item.parsed.transactionNature === 'self_transfer') {
    return { text: 'Self Transfer', bg: theme.warningLight, fg: theme.warning };
  }
  if (item.parsed.reviewReason === 'missing_recipient') {
    return { text: 'Missing Recipient', bg: theme.warningLight, fg: theme.warning };
  }
  return null;
}

export default function SmsImportModal({ visible, onClose }) {
  const db = useSQLiteContext();
  const { theme, isDark } = useTheme();
  const { currency, reloadSettings } = useSettings();
  const { categories, refreshData } = useExpenses();

  const [selectedRange, setSelectedRange] = useState('last_30_days');
  const [customStart, setCustomStart] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() - 30);
    return d;
  });
  const [customEnd, setCustomEnd] = useState(() => new Date());
  const [showPickerMode, setShowPickerMode] = useState(null); // 'start' | 'end' | null

  const [showRationale, setShowRationale] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [importing, setImporting] = useState(false);
  const [scanResult, setScanResult] = useState(null);
  const [previewItems, setPreviewItems] = useState([]);
  const [importSummary, setImportSummary] = useState(null);
  const [categoryEditItemId, setCategoryEditItemId] = useState(null);

  const selectedCount = useMemo(
    () => previewItems.filter((item) => item.selected).length,
    [previewItems]
  );

  const runScan = async () => {
    if (!isSmsNativeSupported()) {
      Alert.alert(
        'Android Build Required',
        'SMS inbox scanning requires an Android native build (APK / development build) with SMS permissions.'
      );
      return;
    }

    const status = await getSmsPermissionStatus();
    if (!status.readSms) {
      setShowRationale(true);
      return;
    }

    await performScan();
  };

  const handleConfirmRationale = async () => {
    setShowRationale(false);
    const result = await requestSmsPermissions();
    if (!result.readSms) {
      Alert.alert(
        'Permission Denied',
        'SMS permission was not granted. You can continue using ExpenseTracker normally with manual entry, or grant SMS permission in Android Settings later.'
      );
      return;
    }
    await performScan();
  };

  const performScan = async () => {
    if (selectedRange === 'custom' && customStart > customEnd) {
      Alert.alert('Invalid Date Range', 'Start date must be on or before end date.');
      return;
    }

    setScanning(true);
    setImportSummary(null);
    try {
      const window = computeTimeWindow(selectedRange, customStart, customEnd);
      const result = await scanHistoricalSmsForPreview(db, window);
      setScanResult(result.counts);
      setPreviewItems(result.items);
    } catch (e) {
      Alert.alert('Scan Failed', e?.message || 'Could not scan SMS inbox.');
    } finally {
      setScanning(false);
    }
  };

  const toggleItemSelected = (id) => {
    setPreviewItems((prev) =>
      prev.map((item) => (item.id === id ? { ...item, selected: !item.selected } : item))
    );
  };

  const toggleItemType = (id) => {
    setPreviewItems((prev) =>
      prev.map((item) =>
        item.id === id
          ? { ...item, targetType: item.targetType === 'expense' ? 'income' : 'expense' }
          : item
      )
    );
  };

  const toggleRememberMerchant = (id) => {
    setPreviewItems((prev) =>
      prev.map((item) =>
        item.id === id ? { ...item, rememberMerchant: !item.rememberMerchant } : item
      )
    );
  };

  const handleConfirmImport = async () => {
    if (selectedCount === 0) return;
    setImporting(true);
    try {
      const result = await commitHistoricalImport(db, previewItems);
      await Promise.all([refreshData(), reloadSettings()]);
      setImportSummary({
        ...result,
        duplicatesInScan: scanResult?.duplicates ?? 0,
        unrecognizedInScan: (scanResult?.unsupported ?? 0) + (scanResult?.ignored ?? 0) + (scanResult?.invalid ?? 0),
      });
      setPreviewItems([]);
    } catch (e) {
      Alert.alert('Import Failed', e?.message || 'Failed to import selected transactions.');
    } finally {
      setImporting(false);
    }
  };

  const handleClose = () => {
    setImportSummary(null);
    onClose();
  };

  const editingItem = previewItems.find((i) => i.id === categoryEditItemId);

  return (
    <Modal visible={visible} animationType="slide" transparent>
      <View style={[styles.overlay, { backgroundColor: theme.overlay }]}>
        <View style={[styles.sheet, { backgroundColor: theme.background }]}>
          <View style={[styles.header, { borderBottomColor: theme.border }]}>
            <Text style={[styles.title, { color: theme.text }]}>Import Past Transactions</Text>
            <TouchableOpacity onPress={handleClose}>
              <Ionicons name="close-circle" size={28} color={theme.textSecondary} />
            </TouchableOpacity>
          </View>

          <ScrollView style={styles.content} showsVerticalScrollIndicator={false}>
            {/* Time range selector */}
            <Text style={[styles.label, { color: theme.textSecondary }]}>Time Range</Text>
            <View style={styles.rangeGrid}>
              {RANGE_OPTIONS.map((opt) => {
                const active = selectedRange === opt.id;
                return (
                  <TouchableOpacity
                    key={opt.id}
                    style={[
                      styles.rangeChip,
                      {
                        backgroundColor: active ? theme.primary : theme.surface,
                        borderColor: active ? theme.primary : theme.border,
                      },
                    ]}
                    onPress={() => setSelectedRange(opt.id)}
                  >
                    <Text
                      style={[
                        styles.rangeChipText,
                        { color: active ? (isDark ? '#000000' : '#FFFFFF') : theme.text },
                      ]}
                    >
                      {opt.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            {selectedRange === 'custom' && (
              <View style={styles.customDatesRow}>
                <TouchableOpacity
                  style={[styles.dateBtn, { backgroundColor: theme.surface, borderColor: theme.border }]}
                  onPress={() => setShowPickerMode('start')}
                >
                  <Text style={[styles.dateBtnLabel, { color: theme.textSecondary }]}>From</Text>
                  <Text style={[styles.dateBtnVal, { color: theme.text }]}>
                    {customStart.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.dateBtn, { backgroundColor: theme.surface, borderColor: theme.border }]}
                  onPress={() => setShowPickerMode('end')}
                >
                  <Text style={[styles.dateBtnLabel, { color: theme.textSecondary }]}>To</Text>
                  <Text style={[styles.dateBtnVal, { color: theme.text }]}>
                    {customEnd.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}
                  </Text>
                </TouchableOpacity>
              </View>
            )}

            {showPickerMode && (
              <DateTimePicker
                value={showPickerMode === 'start' ? customStart : customEnd}
                mode="date"
                display={Platform.OS === 'ios' ? 'inline' : 'default'}
                maximumDate={new Date()}
                onChange={(_, date) => {
                  const mode = showPickerMode;
                  setShowPickerMode(Platform.OS === 'ios' ? mode : null);
                  if (date) {
                    if (mode === 'start') setCustomStart(date);
                    else setCustomEnd(date);
                  }
                }}
              />
            )}

            <TouchableOpacity
              style={[styles.scanBtn, { backgroundColor: theme.primary }]}
              onPress={runScan}
              disabled={scanning || importing}
            >
              {scanning ? (
                <ActivityIndicator size="small" color={isDark ? '#000000' : '#FFFFFF'} />
              ) : (
                <Ionicons name="search-outline" size={18} color={isDark ? '#000000' : '#FFFFFF'} />
              )}
              <Text style={[styles.scanBtnText, { color: isDark ? '#000000' : '#FFFFFF' }]}>
                {scanning ? 'Scanning Inbox Locally...' : 'Scan SMS Messages'}
              </Text>
            </TouchableOpacity>

            {/* Post-import summary */}
            {importSummary && (
              <View style={[styles.summaryCard, { backgroundColor: theme.surface, borderColor: theme.primary }]}>
                <View style={styles.summaryHeader}>
                  <Ionicons name="checkmark-circle" size={22} color={theme.primary} />
                  <Text style={[styles.summaryTitle, { color: theme.text }]}>Import Complete</Text>
                </View>
                <Text style={[styles.summaryLine, { color: theme.text }]}>
                  Imported: {importSummary.totalImported} ({importSummary.importedExpenses} expenses, {importSummary.importedIncomes} income)
                </Text>
                <Text style={[styles.summaryLine, { color: theme.textSecondary }]}>
                  Skipped / Unchecked: {importSummary.skippedCount}
                </Text>
                <Text style={[styles.summaryLine, { color: theme.textSecondary }]}>
                  Duplicates avoided: {importSummary.duplicatesInScan + importSummary.skippedDuplicates}
                </Text>
                <Text style={[styles.summaryLine, { color: theme.textSecondary }]}>
                  Ignored / Unsupported SMS: {importSummary.unrecognizedInScan}
                </Text>
              </View>
            )}

            {/* Scan summary */}
            {scanResult && !importSummary && (
              <View style={[styles.scanSummaryBar, { backgroundColor: theme.surfaceElevated, borderColor: theme.border }]}>
                <Text style={[styles.scanSummaryText, { color: theme.text }]}>
                  Scanned {scanResult.scannedCount} SMS • Ready: {scanResult.ready} • Flagged: {scanResult.flagged} • Duplicates: {scanResult.duplicates + scanResult.deleted} • Ignored/Unsupported: {scanResult.ignored + scanResult.unsupported + scanResult.invalid}
                </Text>
              </View>
            )}

            {/* Preview list */}
            {previewItems.length > 0 && (
              <View style={styles.previewHeaderRow}>
                <Text style={[styles.label, { color: theme.textSecondary, marginBottom: 0 }]}>
                  Preview ({selectedCount}/{previewItems.length} selected)
                </Text>
                <TouchableOpacity
                  onPress={() => {
                    const selectAll = selectedCount < previewItems.length;
                    setPreviewItems((prev) =>
                      prev.map((item) => ({
                        ...item,
                        selected:
                          item.duplicateStatus === 'exact_duplicate' ? false : selectAll,
                      }))
                    );
                  }}
                >
                  <Text style={[styles.selectAllText, { color: theme.primary }]}>
                    {selectedCount < previewItems.length ? 'Select Eligible' : 'Deselect All'}
                  </Text>
                </TouchableOpacity>
              </View>
            )}

            {previewItems.map((item) => {
              const badge = getStatusBadgeInfo(item, theme);
              const isExactDup = item.duplicateStatus === 'exact_duplicate';
              const cat = categories.find((c) => c.id === item.categoryId);

              return (
                <View
                  key={item.id}
                  style={[
                    styles.previewCard,
                    {
                      backgroundColor: theme.surface,
                      borderColor: item.selected ? theme.primary : theme.border,
                      opacity: isExactDup ? 0.65 : 1,
                    },
                  ]}
                >
                  <TouchableOpacity
                    style={styles.previewTop}
                    onPress={() => !isExactDup && toggleItemSelected(item.id)}
                    disabled={isExactDup}
                  >
                    <Ionicons
                      name={item.selected ? 'checkbox' : 'square-outline'}
                      size={22}
                      color={item.selected ? theme.primary : theme.textTertiary}
                    />
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.previewTitle, { color: theme.text }]} numberOfLines={1}>
                        {item.parsed.counterparty || 'Unknown Recipient'}
                      </Text>
                      <Text style={[styles.previewMeta, { color: theme.textSecondary }]}>
                        {formatTransactionDate(item.date)} • {item.parsed.bankName} • {item.parsed.paymentMethod}
                        {item.parsed.accountNumberMasked ? ` • ${item.parsed.accountNumberMasked}` : ''}
                      </Text>
                    </View>
                    <Text
                      style={[
                        styles.previewAmount,
                        { color: item.targetType === 'income' ? theme.success : theme.text },
                      ]}
                    >
                      {item.targetType === 'income' ? '+' : ''}
                      {formatCurrency(item.amount, currency)}
                    </Text>
                  </TouchableOpacity>

                  <View style={styles.previewControls}>
                    {badge && (
                      <View style={[styles.statusBadge, { backgroundColor: badge.bg }]}>
                        <Text style={[styles.statusBadgeText, { color: badge.fg }]}>{badge.text}</Text>
                      </View>
                    )}

                    {!isExactDup && (
                      <>
                        <TouchableOpacity
                          style={[styles.miniChip, { backgroundColor: theme.surfaceElevated, borderColor: theme.border }]}
                          onPress={() => toggleItemType(item.id)}
                        >
                          <Text style={[styles.miniChipText, { color: theme.text }]}>
                            {item.targetType === 'expense' ? 'Expense' : 'Income'}
                          </Text>
                        </TouchableOpacity>

                        {item.targetType === 'expense' && (
                          <TouchableOpacity
                            style={[styles.miniChip, { backgroundColor: theme.surfaceElevated, borderColor: theme.border }]}
                            onPress={() => setCategoryEditItemId(item.id)}
                          >
                            <Ionicons name={cat?.icon || 'ellipsis-horizontal'} size={12} color={theme.text} />
                            <Text style={[styles.miniChipText, { color: theme.text }]}>
                              {cat?.name || item.categoryName || 'Other'}
                            </Text>
                          </TouchableOpacity>
                        )}

                        {item.targetType === 'expense' && Boolean(item.parsed.counterparty) && (
                          <TouchableOpacity
                            style={[
                              styles.miniChip,
                              {
                                backgroundColor: item.rememberMerchant ? theme.primaryLight : theme.surfaceElevated,
                                borderColor: item.rememberMerchant ? theme.primary : theme.border,
                              },
                            ]}
                            onPress={() => toggleRememberMerchant(item.id)}
                          >
                            <Text
                              style={[
                                styles.miniChipText,
                                { color: item.rememberMerchant ? theme.primary : theme.textSecondary },
                              ]}
                            >
                              {item.rememberMerchant ? '✓ Remember' : 'Remember'}
                            </Text>
                          </TouchableOpacity>
                        )}
                      </>
                    )}
                  </View>
                </View>
              );
            })}

            {scanResult && previewItems.length === 0 && !importSummary && (
              <View style={[styles.emptyBox, { backgroundColor: theme.surface, borderColor: theme.border }]}>
                <Text style={[styles.emptyText, { color: theme.textSecondary }]}>
                  No supported bank transactions found in the selected time range.
                </Text>
              </View>
            )}
            <View style={{ height: 24 }} />
          </ScrollView>

          {previewItems.length > 0 && (
            <View style={[styles.footer, { borderTopColor: theme.border }]}>
              <TouchableOpacity
                style={[
                  styles.importBtn,
                  { backgroundColor: theme.primary, opacity: selectedCount > 0 ? 1 : 0.5 },
                ]}
                onPress={handleConfirmImport}
                disabled={selectedCount === 0 || importing}
              >
                {importing ? (
                  <ActivityIndicator size="small" color={isDark ? '#000000' : '#FFFFFF'} />
                ) : (
                  <Text style={[styles.importBtnText, { color: isDark ? '#000000' : '#FFFFFF' }]}>
                    Import {selectedCount} Transaction{selectedCount === 1 ? '' : 's'}
                  </Text>
                )}
              </TouchableOpacity>
            </View>
          )}
        </View>
      </View>

      <SmsRationaleModal
        visible={showRationale}
        mode="import"
        onCancel={() => setShowRationale(false)}
        onConfirm={handleConfirmRationale}
      />

      <CategoryPicker
        visible={categoryEditItemId !== null}
        onClose={() => setCategoryEditItemId(null)}
        selectedId={editingItem?.categoryId}
        onSelect={(cat) => {
          setPreviewItems((prev) =>
            prev.map((item) =>
              item.id === categoryEditItemId
                ? { ...item, categoryId: cat.id, categoryName: cat.name }
                : item
            )
          );
          setCategoryEditItemId(null);
        }}
      />
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, justifyContent: 'flex-end' },
  sheet: { borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingBottom: 20, height: '88%' },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 20, paddingVertical: 16, borderBottomWidth: 1 },
  title: { fontSize: 18, fontWeight: '700' },
  content: { paddingHorizontal: 16, paddingTop: 14 },
  label: { fontSize: 12, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 8 },
  rangeGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 14 },
  rangeChip: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 16, borderWidth: 1 },
  rangeChipText: { fontSize: 12, fontWeight: '600' },
  customDatesRow: { flexDirection: 'row', gap: 10, marginBottom: 14 },
  dateBtn: { flex: 1, borderRadius: 12, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 10 },
  dateBtnLabel: { fontSize: 11, fontWeight: '600' },
  dateBtnVal: { fontSize: 14, fontWeight: '700', marginTop: 2 },
  scanBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingVertical: 14, borderRadius: 14, marginBottom: 14 },
  scanBtnText: { fontSize: 15, fontWeight: '700' },
  scanSummaryBar: { borderRadius: 12, borderWidth: 1, padding: 12, marginBottom: 14 },
  scanSummaryText: { fontSize: 12, lineHeight: 18 },
  summaryCard: { borderRadius: 16, borderWidth: 1.5, padding: 16, marginBottom: 14, gap: 4 },
  summaryHeader: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 4 },
  summaryTitle: { fontSize: 16, fontWeight: '700' },
  summaryLine: { fontSize: 13 },
  previewHeaderRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 },
  selectAllText: { fontSize: 13, fontWeight: '700' },
  previewCard: { borderRadius: 14, borderWidth: 1, padding: 12, marginBottom: 10 },
  previewTop: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  previewTitle: { fontSize: 14, fontWeight: '700' },
  previewMeta: { fontSize: 11, marginTop: 2 },
  previewAmount: { fontSize: 15, fontWeight: '800', fontVariant: ['tabular-nums'] },
  previewControls: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 10, paddingLeft: 32 },
  statusBadge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999 },
  statusBadgeText: { fontSize: 10, fontWeight: '700' },
  miniChip: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 9, paddingVertical: 4, borderRadius: 999, borderWidth: 1 },
  miniChipText: { fontSize: 11, fontWeight: '600' },
  emptyBox: { borderRadius: 14, borderWidth: 1, padding: 16, alignItems: 'center' },
  emptyText: { fontSize: 13, textAlign: 'center' },
  footer: { paddingHorizontal: 16, paddingTop: 12, borderTopWidth: 1 },
  importBtn: { paddingVertical: 14, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  importBtnText: { fontSize: 15, fontWeight: '700' },
});
