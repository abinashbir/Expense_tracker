import { Ionicons } from '@expo/vector-icons';
import DateTimePicker from '@react-native-community/datetimepicker';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useState } from 'react';
import {
    ActivityIndicator,
    Alert, KeyboardAvoidingView,
    Platform,
    ScrollView,
    StyleSheet,
    Switch,
    Text, TextInput, TouchableOpacity,
    View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import CategoryPicker from '../../components/CategoryPicker';
import { useExpenses } from '../../context/ExpenseContext';
import { useSettings } from '../../context/SettingsContext';
import { useTheme } from '../../context/ThemeContext';
import { getExpenseById, upsertMerchantCategoryRule } from '../../db/queries';
import { normalizeMerchantKey } from '../../utils/sms/categorizer';

export default function EditExpenseScreen() {
  const router = useRouter();
  const { id } = useLocalSearchParams();
  const db = useSQLiteContext();
  const { theme, isDark } = useTheme();
  const { currency } = useSettings();
  const { updateExpense, deleteExpense, categories } = useExpenses();

  const [loading, setLoading] = useState(true);
  const [amount, setAmount] = useState('');
  const [selectedCategory, setSelectedCategory] = useState(null);
  const [date, setDate] = useState(new Date());
  const [notes, setNotes] = useState('');
  const [smsMeta, setSmsMeta] = useState(null);
  const [originalCategoryId, setOriginalCategoryId] = useState(null);
  const [rememberMerchant, setRememberMerchant] = useState(false);
  const [showCategoryPicker, setShowCategoryPicker] = useState(false);
  const [showDatePicker, setShowDatePicker] = useState(false);

  useEffect(() => {
    loadExpense();
  }, [id]);

  const loadExpense = async () => {
    try {
      const expense = await getExpenseById(db, parseInt(id));
      if (!expense) {
        Alert.alert('Error', 'Expense not found');
        router.back();
        return;
      }

      setAmount(expense.amount.toString());
      setSelectedCategory({
        id: expense.category_id,
        name: expense.category_name,
        icon: expense.category_icon,
        color: expense.category_color,
      });
      setOriginalCategoryId(expense.category_id);
      setDate(new Date(expense.date + 'T00:00:00'));
      setNotes(expense.notes || '');
      if (expense.source === 'sms') {
        setSmsMeta({
          bankName: expense.bank_name,
          paymentMethod: expense.payment_method,
          accountMasked: expense.account_masked,
          upiRef: expense.upi_ref,
          counterparty: expense.counterparty,
        });
      }
    } catch (e) {
      console.error('Load expense error:', e);
      Alert.alert('Error', 'Failed to load expense');
      router.back();
    }
    setLoading(false);
  };

  const formatDateDisplay = (d) => {
    return d.toLocaleDateString('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  };

  const handleUpdate = async () => {
    const parsedAmount = parseFloat(amount);
    if (!amount || isNaN(parsedAmount) || parsedAmount <= 0) {
      Alert.alert('Invalid Amount', 'Please enter a valid amount.');
      return;
    }
    if (!selectedCategory) {
      Alert.alert('Select Category', 'Please select a category.');
      return;
    }

    const dateStr = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

    try {
      await updateExpense(parseInt(id), {
        amount: parsedAmount,
        category_id: selectedCategory.id,
        date: dateStr,
        notes: notes.trim(),
      });
      if (rememberMerchant && smsMeta?.counterparty) {
        const key = normalizeMerchantKey(smsMeta.counterparty);
        if (key) {
          await upsertMerchantCategoryRule(db, key, smsMeta.counterparty, selectedCategory.id);
        }
      }
      router.back();
    } catch (e) {
      console.error('Update error:', e);
      Alert.alert('Error', 'Failed to update expense.');
    }
  };

  const handleDelete = () => {
    Alert.alert(
      'Delete Expense',
      'Are you sure you want to delete this expense?',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            await deleteExpense(parseInt(id));
            router.back();
          },
        },
      ]
    );
  };

  if (loading) {
    return (
      <SafeAreaView style={[styles.safeArea, { backgroundColor: theme.background }]}>
        <View style={styles.loading}>
          <ActivityIndicator size="large" color={theme.primary} />
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={[styles.safeArea, { backgroundColor: theme.background }]}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        {/* Header */}
        <View style={[styles.header, { borderBottomColor: theme.border }]}>
          <TouchableOpacity onPress={() => router.back()} style={styles.backBtn}>
            <Ionicons name="arrow-back" size={24} color={theme.text} />
          </TouchableOpacity>
          <Text style={[styles.headerTitle, { color: theme.text }]}>Edit Expense</Text>
          <TouchableOpacity onPress={handleDelete} style={styles.deleteHeaderBtn}>
            <Ionicons name="trash-outline" size={22} color={theme.danger} />
          </TouchableOpacity>
        </View>

        <ScrollView
          contentContainerStyle={styles.content}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          {/* Amount */}
          <View style={[styles.amountCard, { backgroundColor: theme.surface, borderColor: theme.border }]}>
            <Text style={[styles.currencySymbol, { color: theme.primary }]}>{currency}</Text>
            <TextInput
              style={[styles.amountInput, { color: theme.text }]}
              value={amount}
              onChangeText={setAmount}
              placeholder="0.00"
              placeholderTextColor={theme.textTertiary}
              keyboardType="decimal-pad"
            />
          </View>

          {/* Category */}
          <Text style={[styles.label, { color: theme.textSecondary }]}>Category</Text>
          <TouchableOpacity
            style={[styles.selectField, {
              backgroundColor: theme.surface,
              borderColor: theme.border,
            }]}
            onPress={() => setShowCategoryPicker(true)}
          >
            {selectedCategory ? (
              <View style={styles.selectedRow}>
                <View style={[styles.catIcon, { backgroundColor: theme.surfaceElevated, borderColor: theme.border, borderWidth: 1 }]}>
                  <Ionicons name={selectedCategory.icon} size={20} color={theme.text} />
                </View>
                <Text style={[styles.selectText, { color: theme.text }]}>{selectedCategory.name}</Text>
              </View>
            ) : (
              <Text style={[{ color: theme.textTertiary }]}>Select a category</Text>
            )}
            <Ionicons name="chevron-forward" size={20} color={theme.textTertiary} />
          </TouchableOpacity>

          {smsMeta?.counterparty && selectedCategory && (selectedCategory.id !== originalCategoryId || rememberMerchant) && (
            <View style={[styles.rememberRow, { backgroundColor: theme.surfaceElevated, borderColor: theme.border }]}>
              <View style={{ flex: 1, marginRight: 12 }}>
                <Text style={[styles.rememberTitle, { color: theme.text }]}>
                  Remember category for {smsMeta.counterparty}
                </Text>
                <Text style={[styles.rememberSub, { color: theme.textSecondary }]}>
                  Auto-assign {selectedCategory.name} to future transactions from this merchant
                </Text>
              </View>
              <Switch
                value={rememberMerchant}
                onValueChange={setRememberMerchant}
                trackColor={{ false: theme.border, true: theme.primary }}
                thumbColor={rememberMerchant ? (isDark ? '#000000' : '#FFFFFF') : theme.textTertiary}
              />
            </View>
          )}

          {smsMeta && (
            <View style={[styles.smsMetaCard, { backgroundColor: theme.surface, borderColor: theme.border }]}>
              <View style={styles.smsMetaHeader}>
                <Ionicons name="sparkles-outline" size={14} color={theme.primary} />
                <Text style={[styles.smsMetaBadge, { color: theme.primary }]}>Auto-detected from SMS</Text>
              </View>
              <Text style={[styles.smsMetaDetails, { color: theme.textSecondary }]}>
                {[
                  smsMeta.bankName,
                  smsMeta.paymentMethod,
                  smsMeta.accountMasked ? `A/c ${smsMeta.accountMasked}` : null,
                  smsMeta.upiRef ? `Ref ${smsMeta.upiRef}` : null,
                ].filter(Boolean).join(' • ')}
              </Text>
            </View>
          )}

          {/* Date */}
          <Text style={[styles.label, { color: theme.textSecondary }]}>Date</Text>
          <TouchableOpacity
            style={[styles.selectField, { backgroundColor: theme.surface, borderColor: theme.border }]}
            onPress={() => setShowDatePicker(true)}
          >
            <View style={styles.selectedRow}>
              <View style={[styles.catIcon, { backgroundColor: theme.surfaceElevated, borderColor: theme.border, borderWidth: 1 }]}>
                <Ionicons name="calendar-outline" size={20} color={theme.text} />
              </View>
              <Text style={[styles.selectText, { color: theme.text }]}>{formatDateDisplay(date)}</Text>
            </View>
            <Ionicons name="chevron-forward" size={20} color={theme.textTertiary} />
          </TouchableOpacity>

          {showDatePicker && (
            <DateTimePicker
              value={date}
              mode="date"
              display={Platform.OS === 'ios' ? 'inline' : 'default'}
              onChange={(event, selectedDate) => {
                setShowDatePicker(Platform.OS === 'ios');
                if (selectedDate) setDate(selectedDate);
              }}
              maximumDate={new Date()}
              themeVariant={isDark ? 'dark' : 'light'}
            />
          )}

          {/* Notes */}
          <Text style={[styles.label, { color: theme.textSecondary }]}>Notes</Text>
          <TextInput
            style={[styles.notesInput, { backgroundColor: theme.surface, color: theme.text, borderColor: theme.border }]}
            value={notes}
            onChangeText={setNotes}
            placeholder="Notes..."
            placeholderTextColor={theme.textTertiary}
            multiline
            numberOfLines={3}
            textAlignVertical="top"
          />

          {/* Update Button */}
          <TouchableOpacity
            style={[
              styles.updateBtn,
              {
                backgroundColor: theme.primary,
                borderColor: theme.border,
                borderWidth: isDark ? 0 : 1,
              },
            ]}
            onPress={handleUpdate}
            activeOpacity={0.8}
          >
            <Ionicons name="checkmark-circle-outline" size={20} color={isDark ? '#000000' : '#FFFFFF'} />
            <Text style={[styles.updateBtnText, { color: isDark ? '#000000' : '#FFFFFF' }]}>Update Expense</Text>
          </TouchableOpacity>

          {/* Delete Button */}
          <TouchableOpacity
            style={[styles.deleteBtn, { borderColor: theme.border, backgroundColor: theme.surfaceElevated }]}
            onPress={handleDelete}
            activeOpacity={0.8}
          >
            <Ionicons name="trash-outline" size={18} color={theme.danger} />
            <Text style={[styles.deleteBtnText, { color: theme.danger }]}>Delete Expense</Text>
          </TouchableOpacity>
        </ScrollView>
      </KeyboardAvoidingView>

      <CategoryPicker
        visible={showCategoryPicker}
        onClose={() => setShowCategoryPicker(false)}
        onSelect={setSelectedCategory}
        selectedId={selectedCategory?.id}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1 },
  loading: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingVertical: 14, borderBottomWidth: 1 },
  backBtn: { padding: 4 },
  headerTitle: { fontSize: 18, fontWeight: '700' },
  deleteHeaderBtn: { padding: 4 },
  content: { paddingHorizontal: 20, paddingTop: 20, paddingBottom: 120 },
  amountCard: { flexDirection: 'row', alignItems: 'center', borderRadius: 20, paddingHorizontal: 24, paddingVertical: 20, marginBottom: 24, borderWidth: 1 },
  currencySymbol: { fontSize: 32, fontWeight: '700', marginRight: 8 },
  amountInput: { flex: 1, fontSize: 40, fontWeight: '800', fontVariant: ['tabular-nums'], letterSpacing: -1 },
  label: { fontSize: 13, fontWeight: '600', marginBottom: 8, textTransform: 'uppercase', letterSpacing: 0.5 },
  selectField: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', height: 56, borderRadius: 14, paddingHorizontal: 16, marginBottom: 20, borderWidth: 1 },
  selectedRow: { flexDirection: 'row', alignItems: 'center' },
  catIcon: { width: 36, height: 36, borderRadius: 10, justifyContent: 'center', alignItems: 'center', marginRight: 12 },
  selectText: { fontSize: 15, fontWeight: '600' },
  notesInput: { borderRadius: 14, paddingHorizontal: 16, paddingTop: 14, paddingBottom: 14, fontSize: 15, marginBottom: 20, minHeight: 80, borderWidth: 1 },
  updateBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingVertical: 18, borderRadius: 16, marginTop: 12, gap: 8 },
  updateBtnText: { color: '#FFF', fontSize: 17, fontWeight: '700' },
  deleteBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingVertical: 16, borderRadius: 16, marginTop: 12, borderWidth: 1.5, gap: 8 },
  deleteBtnText: { fontSize: 15, fontWeight: '600' },
  rememberRow: { flexDirection: 'row', alignItems: 'center', padding: 14, borderRadius: 14, borderWidth: 1, marginBottom: 16 },
  rememberTitle: { fontSize: 13, fontWeight: '600' },
  rememberSub: { fontSize: 12, marginTop: 2 },
  smsMetaCard: { borderRadius: 14, borderWidth: 1, padding: 14, marginBottom: 18 },
  smsMetaHeader: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 4 },
  smsMetaBadge: { fontSize: 12, fontWeight: '700' },
  smsMetaDetails: { fontSize: 12 },
});
