import { Ionicons } from '@expo/vector-icons';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useExpenses } from '../context/ExpenseContext';
import { useSettings } from '../context/SettingsContext';
import { useTheme } from '../context/ThemeContext';
import { dismissSmsReviewItem, getSmsReviewItems } from '../db/queries';
import { formatCurrency, formatTransactionDate } from '../utils/formatters';
import { approveSmsReviewItem } from '../utils/sms/smsSync';
import CategoryPicker from './CategoryPicker';

const REASON_LABELS = {
  refund: { label: 'Refund', icon: 'return-up-back-outline' },
  reversal: { label: 'Reversal', icon: 'swap-horizontal-outline' },
  self_transfer: { label: 'Self Transfer', icon: 'repeat-outline' },
  possible_duplicate: { label: 'Possible Duplicate', icon: 'copy-outline' },
  missing_recipient: { label: 'Missing Recipient', icon: 'help-circle-outline' },
};

export default function SmsReviewModal({ visible, onClose }) {
  const db = useSQLiteContext();
  const { theme, isDark } = useTheme();
  const { currency } = useSettings();
  const { categories, refreshData } = useExpenses();

  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(false);
  const [selectedCategories, setSelectedCategories] = useState({});
  const [selectedTypes, setSelectedTypes] = useState({});
  const [rememberMap, setRememberMap] = useState({});
  const [pickerItemId, setPickerItemId] = useState(null);

  const loadItems = useCallback(async () => {
    setLoading(true);
    try {
      const rows = await getSmsReviewItems(db, 'pending');
      setItems(rows);

      const fallbackCat = categories.find((c) => c.name === 'Other') || categories[0];
      const catInit = {};
      const typeInit = {};
      for (const row of rows) {
        catInit[row.id] =
          categories.find((c) => c.id === row.suggested_category_id) || fallbackCat || null;
        typeInit[row.id] = row.tx_type === 'debit' ? 'expense' : 'income';
      }
      setSelectedCategories(catInit);
      setSelectedTypes(typeInit);
    } finally {
      setLoading(false);
    }
  }, [categories, db]);

  useEffect(() => {
    if (visible) {
      loadItems();
    }
  }, [visible, loadItems]);

  const handleApprove = async (item) => {
    try {
      const targetType = selectedTypes[item.id] || (item.tx_type === 'debit' ? 'expense' : 'income');
      const cat = selectedCategories[item.id];
      await approveSmsReviewItem(db, item, {
        targetType,
        categoryId: cat?.id,
        rememberMerchant: Boolean(rememberMap[item.id]),
      });
      await refreshData();
      setItems((prev) => prev.filter((r) => r.id !== item.id));
    } catch (e) {
      Alert.alert('Approval Failed', e?.message || 'Could not approve this transaction.');
    }
  };

  const handleDismiss = async (item) => {
    try {
      await dismissSmsReviewItem(db, item.id);
      await refreshData();
      setItems((prev) => prev.filter((r) => r.id !== item.id));
    } catch (e) {
      Alert.alert('Dismiss Failed', e?.message || 'Could not dismiss item.');
    }
  };

  const activeCategoryForPicker = pickerItemId ? selectedCategories[pickerItemId]?.id : null;

  return (
    <Modal visible={visible} animationType="slide" transparent>
      <View style={[styles.overlay, { backgroundColor: theme.overlay }]}>
        <View style={[styles.sheet, { backgroundColor: theme.background }]}>
          <View style={[styles.header, { borderBottomColor: theme.border }]}>
            <Text style={[styles.title, { color: theme.text }]}>
              Review Transactions ({items.length})
            </Text>
            <TouchableOpacity onPress={onClose}>
              <Ionicons name="close-circle" size={28} color={theme.textSecondary} />
            </TouchableOpacity>
          </View>

          {loading ? (
            <View style={styles.centered}>
              <ActivityIndicator size="large" color={theme.primary} />
            </View>
          ) : items.length === 0 ? (
            <View style={styles.centered}>
              <Ionicons name="checkmark-done-circle-outline" size={44} color={theme.primary} />
              <Text style={[styles.emptyTitle, { color: theme.text }]}>All caught up</Text>
              <Text style={[styles.emptySub, { color: theme.textSecondary }]}>
                No flagged refunds, transfers, possible duplicates, or incomplete SMS transactions pending review.
              </Text>
            </View>
          ) : (
            <ScrollView style={styles.content} showsVerticalScrollIndicator={false}>
              {items.map((item) => {
                const reasonMeta = REASON_LABELS[item.review_reason] || {
                  label: 'Needs Review',
                  icon: 'alert-circle-outline',
                };
                const targetType = selectedTypes[item.id] || 'expense';
                const cat = selectedCategories[item.id];
                const remember = Boolean(rememberMap[item.id]);

                return (
                  <View
                    key={item.id}
                    style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}
                  >
                    <View style={styles.cardTop}>
                      <View style={[styles.reasonPill, { backgroundColor: theme.warningLight }]}>
                        <Ionicons name={reasonMeta.icon} size={13} color={theme.warning} />
                        <Text style={[styles.reasonText, { color: theme.warning }]}>
                          {reasonMeta.label}
                        </Text>
                      </View>
                      <Text style={[styles.amount, { color: targetType === 'income' ? theme.success : theme.text }]}>
                        {targetType === 'income' ? '+' : ''}{formatCurrency(item.amount, currency)}
                      </Text>
                    </View>

                    <Text style={[styles.party, { color: theme.text }]}>
                      {item.counterparty || 'Unknown Recipient'}
                    </Text>
                    <Text style={[styles.meta, { color: theme.textSecondary }]}>
                      {[
                        formatTransactionDate(item.date),
                        item.bank_name,
                        item.payment_method,
                        item.account_masked ? `A/c ${item.account_masked}` : null,
                        item.upi_ref ? `Ref ${item.upi_ref}` : null,
                      ]
                        .filter(Boolean)
                        .join(' • ')}
                    </Text>

                    {/* Type Toggle */}
                    <View style={[styles.typeRow, { backgroundColor: theme.surfaceElevated }]}>
                      {['expense', 'income'].map((t) => (
                        <TouchableOpacity
                          key={t}
                          style={[styles.typeBtn, targetType === t && { backgroundColor: theme.primary }]}
                          onPress={() => setSelectedTypes((prev) => ({ ...prev, [item.id]: t }))}
                        >
                          <Text
                            style={[
                              styles.typeBtnText,
                              {
                                color:
                                  targetType === t
                                    ? isDark
                                      ? '#000000'
                                      : '#FFFFFF'
                                    : theme.textSecondary,
                              },
                            ]}
                          >
                            {t === 'expense' ? 'Record Expense' : 'Record Income'}
                          </Text>
                        </TouchableOpacity>
                      ))}
                    </View>

                    {targetType === 'expense' && (
                      <>
                        <TouchableOpacity
                          style={[
                            styles.catBtn,
                            { backgroundColor: theme.surfaceElevated, borderColor: theme.border },
                          ]}
                          onPress={() => setPickerItemId(item.id)}
                        >
                          <Ionicons name={cat?.icon || 'ellipsis-horizontal'} size={16} color={theme.text} />
                          <Text style={[styles.catBtnText, { color: theme.text }]}>
                            Category: {cat?.name || 'Other'}
                          </Text>
                          <Ionicons name="chevron-down" size={16} color={theme.textSecondary} />
                        </TouchableOpacity>

                        {Boolean(item.counterparty) && (
                          <View style={styles.rememberRow}>
                            <Text style={[styles.rememberLabel, { color: theme.textSecondary }]}>
                              Remember for {item.counterparty}
                            </Text>
                            <Switch
                              value={remember}
                              onValueChange={(val) =>
                                setRememberMap((prev) => ({ ...prev, [item.id]: val }))
                              }
                              trackColor={{ false: theme.border, true: theme.primary }}
                              thumbColor={remember ? (isDark ? '#000000' : '#FFFFFF') : theme.textTertiary}
                            />
                          </View>
                        )}
                      </>
                    )}

                    <View style={styles.actionRow}>
                      <TouchableOpacity
                        style={[styles.dismissBtn, { borderColor: theme.border }]}
                        onPress={() => handleDismiss(item)}
                      >
                        <Text style={[styles.dismissText, { color: theme.textSecondary }]}>Ignore</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={[styles.approveBtn, { backgroundColor: theme.primary }]}
                        onPress={() => handleApprove(item)}
                      >
                        <Ionicons name="checkmark" size={16} color={isDark ? '#000000' : '#FFFFFF'} />
                        <Text style={[styles.approveText, { color: isDark ? '#000000' : '#FFFFFF' }]}>
                          Approve
                        </Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                );
              })}
              <View style={{ height: 24 }} />
            </ScrollView>
          )}
        </View>
      </View>

      <CategoryPicker
        visible={pickerItemId !== null}
        onClose={() => setPickerItemId(null)}
        selectedId={activeCategoryForPicker}
        onSelect={(cat) => {
          if (pickerItemId) {
            setSelectedCategories((prev) => ({ ...prev, [pickerItemId]: cat }));
          }
          setPickerItemId(null);
        }}
      />
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, justifyContent: 'flex-end' },
  sheet: { borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingBottom: 24, height: '82%' },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 20, paddingVertical: 16, borderBottomWidth: 1 },
  title: { fontSize: 18, fontWeight: '700' },
  centered: { flex: 1, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 28 },
  emptyTitle: { fontSize: 17, fontWeight: '700', marginTop: 12 },
  emptySub: { fontSize: 13, textAlign: 'center', marginTop: 6, lineHeight: 19 },
  content: { paddingHorizontal: 16, paddingTop: 14 },
  card: { borderRadius: 16, borderWidth: 1, padding: 14, marginBottom: 12 },
  cardTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 },
  reasonPill: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 },
  reasonText: { fontSize: 11, fontWeight: '700' },
  amount: { fontSize: 18, fontWeight: '800', fontVariant: ['tabular-nums'] },
  party: { fontSize: 15, fontWeight: '700' },
  meta: { fontSize: 12, marginTop: 3, marginBottom: 12 },
  typeRow: { flexDirection: 'row', borderRadius: 10, padding: 3, marginBottom: 10 },
  typeBtn: { flex: 1, paddingVertical: 7, borderRadius: 8, alignItems: 'center' },
  typeBtnText: { fontSize: 12, fontWeight: '700' },
  catBtn: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 10, borderWidth: 1, marginBottom: 8 },
  catBtnText: { flex: 1, fontSize: 13, fontWeight: '600' },
  rememberRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 },
  rememberLabel: { fontSize: 12, flex: 1, marginRight: 8 },
  actionRow: { flexDirection: 'row', gap: 10, marginTop: 4 },
  dismissBtn: { flex: 1, paddingVertical: 10, borderRadius: 10, borderWidth: 1, alignItems: 'center' },
  dismissText: { fontSize: 13, fontWeight: '600' },
  approveBtn: { flex: 1.5, paddingVertical: 10, borderRadius: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  approveText: { fontSize: 13, fontWeight: '700' },
});
