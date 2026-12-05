import { useSQLiteContext } from 'expo-sqlite';
import { AppState } from 'react-native';
import { createContext, useCallback, useContext, useEffect, useReducer, useRef } from 'react';
import * as queries from '../db/queries';
import { getCurrentMonth } from '../utils/formatters';
import { subscribeToIncomingSms } from '../utils/sms/nativeBridge';
import { syncPendingAndRecentSms } from '../utils/sms/smsSync';
import { useSettings } from './SettingsContext';

// Action types
const ACTIONS = {
  SET_EXPENSES: 'SET_EXPENSES',
  SET_INCOMES: 'SET_INCOMES',
  SET_CATEGORIES: 'SET_CATEGORIES',
  SET_BUDGETS: 'SET_BUDGETS',
  SET_MONTHLY_TOTAL: 'SET_MONTHLY_TOTAL',
  SET_MONTHLY_INCOME: 'SET_MONTHLY_INCOME',
  SET_TOTAL_MONTHLY_BUDGET: 'SET_TOTAL_MONTHLY_BUDGET',
  SET_CARRIED_FORWARD_BUDGET: 'SET_CARRIED_FORWARD_BUDGET',
  SET_CATEGORY_BREAKDOWN: 'SET_CATEGORY_BREAKDOWN',
  SET_SELECTED_MONTH: 'SET_SELECTED_MONTH',
  SET_LOADING: 'SET_LOADING',
  SET_FILTERS: 'SET_FILTERS',
  CLEAR_FILTERS: 'CLEAR_FILTERS',
  SET_PENDING_REVIEW_COUNT: 'SET_PENDING_REVIEW_COUNT',
};

const initialState = {
  expenses: [],
  incomes: [],
  categories: [],
  budgets: [],
  monthlyTotal: 0,
  monthlyIncome: 0,
  totalMonthlyBudget: 0,
  carriedForwardBudget: 0,
  categoryBreakdown: [],
  selectedMonth: getCurrentMonth(),
  loading: true,
  filters: {},
  pendingReviewCount: 0,
};

function reducer(state, action) {
  switch (action.type) {
    case ACTIONS.SET_EXPENSES:
      return { ...state, expenses: action.payload };
    case ACTIONS.SET_INCOMES:
      return { ...state, incomes: action.payload };
    case ACTIONS.SET_CATEGORIES:
      return { ...state, categories: action.payload };
    case ACTIONS.SET_BUDGETS:
      return { ...state, budgets: action.payload };
    case ACTIONS.SET_MONTHLY_TOTAL:
      return { ...state, monthlyTotal: action.payload };
    case ACTIONS.SET_MONTHLY_INCOME:
      return { ...state, monthlyIncome: action.payload };
    case ACTIONS.SET_TOTAL_MONTHLY_BUDGET:
      return { ...state, totalMonthlyBudget: action.payload };
    case ACTIONS.SET_CARRIED_FORWARD_BUDGET:
      return { ...state, carriedForwardBudget: action.payload };
    case ACTIONS.SET_CATEGORY_BREAKDOWN:
      return { ...state, categoryBreakdown: action.payload };
    case ACTIONS.SET_SELECTED_MONTH:
      return { ...state, selectedMonth: action.payload };
    case ACTIONS.SET_LOADING:
      return { ...state, loading: action.payload };
    case ACTIONS.SET_FILTERS:
      return { ...state, filters: action.payload };
    case ACTIONS.CLEAR_FILTERS:
      return { ...state, filters: {} };
    case ACTIONS.SET_PENDING_REVIEW_COUNT:
      return { ...state, pendingReviewCount: action.payload };
    default:
      return state;
  }
}

const ExpenseContext = createContext(null);

export function ExpenseProvider({ children }) {
  const db = useSQLiteContext();
  const { smsSettings, reloadSettings } = useSettings();
  const [state, dispatch] = useReducer(reducer, initialState);
  const activeMonthRef = useRef(getCurrentMonth());
  const syncingSmsRef = useRef(false);

  const loadExpenses = useCallback(async () => {
    const filters = {
      ...state.filters,
      startDate: `${state.selectedMonth}-01`,
      endDate: `${state.selectedMonth}-31`,
    };
    const expenses = await queries.getAllExpenses(db, filters);
    dispatch({ type: ACTIONS.SET_EXPENSES, payload: expenses });
  }, [db, state.selectedMonth, state.filters]);

  const loadIncomes = useCallback(async () => {
    const incomes = await queries.getMonthlyIncomes(db, state.selectedMonth);
    dispatch({ type: ACTIONS.SET_INCOMES, payload: incomes });
  }, [db, state.selectedMonth]);

  const loadCategories = useCallback(async () => {
    const categories = await queries.getAllCategories(db);
    dispatch({ type: ACTIONS.SET_CATEGORIES, payload: categories });
  }, [db]);

  const loadBudgets = useCallback(async () => {
    const budgets = await queries.getBudgets(db, state.selectedMonth);
    dispatch({ type: ACTIONS.SET_BUDGETS, payload: budgets });
  }, [db, state.selectedMonth]);

  const loadMonthlyTotal = useCallback(async () => {
    const total = await queries.getMonthlyTotal(db, state.selectedMonth);
    dispatch({ type: ACTIONS.SET_MONTHLY_TOTAL, payload: total });
  }, [db, state.selectedMonth]);

  const loadMonthlyIncome = useCallback(async () => {
    const income = await queries.getMonthlyIncome(db, state.selectedMonth);
    dispatch({ type: ACTIONS.SET_MONTHLY_INCOME, payload: income });
  }, [db, state.selectedMonth]);

  const loadTotalMonthlyBudget = useCallback(async () => {
    const budget = await queries.getTotalMonthlyBudget(db, state.selectedMonth);
    dispatch({ type: ACTIONS.SET_TOTAL_MONTHLY_BUDGET, payload: budget });
  }, [db, state.selectedMonth]);

  const loadCarriedForwardBudget = useCallback(async () => {
    const budget = await queries.getMonthlyCarriedForwardBudget(db, state.selectedMonth);
    dispatch({ type: ACTIONS.SET_CARRIED_FORWARD_BUDGET, payload: budget });
  }, [db, state.selectedMonth]);

  const loadCategoryBreakdown = useCallback(async () => {
    const breakdown = await queries.getCategoryBreakdown(db, state.selectedMonth);
    dispatch({ type: ACTIONS.SET_CATEGORY_BREAKDOWN, payload: breakdown });
  }, [db, state.selectedMonth]);

  const loadPendingReviewCount = useCallback(async () => {
    const count = await queries.getPendingSmsReviewCount(db);
    dispatch({ type: ACTIONS.SET_PENDING_REVIEW_COUNT, payload: count });
  }, [db]);

  const loadAllData = useCallback(async () => {
    dispatch({ type: ACTIONS.SET_LOADING, payload: true });
    try {
      await Promise.all([
        loadExpenses(),
        loadIncomes(),
        loadCategories(),
        loadBudgets(),
        loadMonthlyTotal(),
        loadMonthlyIncome(),
        loadTotalMonthlyBudget(),
        loadCarriedForwardBudget(),
        loadCategoryBreakdown(),
        loadPendingReviewCount(),
      ]);
    } catch (e) {
      console.error('Failed to load data:', e);
    }
    dispatch({ type: ACTIONS.SET_LOADING, payload: false });
  }, [
    loadExpenses,
    loadIncomes,
    loadCategories,
    loadBudgets,
    loadMonthlyTotal,
    loadMonthlyIncome,
    loadTotalMonthlyBudget,
    loadCarriedForwardBudget,
    loadCategoryBreakdown,
    loadPendingReviewCount,
  ]);

  const syncPendingSmsNow = useCallback(async () => {
    if (syncingSmsRef.current) return null;
    syncingSmsRef.current = true;
    try {
      const result = await syncPendingAndRecentSms(db);
      if (result && (result.importedExpenses > 0 || result.importedIncomes > 0 || result.flaggedForReview > 0)) {
        await Promise.all([loadAllData(), reloadSettings()]);
      }
      return result;
    } catch (e) {
      console.error('SMS sync error:', e);
      return null;
    } finally {
      syncingSmsRef.current = false;
    }
  }, [db, loadAllData, reloadSettings]);

  // Reload whenever the selected month or active filters change.
  useEffect(() => {
    loadAllData();
  }, [loadAllData]);

  // Drain any background SMS when tracking is enabled or app launches.
  useEffect(() => {
    if (!smsSettings.trackingEnabled) return;
    syncPendingSmsNow();
    const unsubscribe = subscribeToIncomingSms(() => {
      syncPendingSmsNow();
    });
    return unsubscribe;
  }, [smsSettings.trackingEnabled, syncPendingSmsNow]);

  // Catch month transitions and incoming background SMS when returning to foreground.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', async (nextState) => {
      if (nextState !== 'active') return;
      const currentMonth = getCurrentMonth();

      if (currentMonth !== activeMonthRef.current) {
        try {
          await queries.processMonthlyBudgetRollovers(db, currentMonth);
          activeMonthRef.current = currentMonth;
          await loadAllData();
        } catch (error) {
          console.error('Failed to process monthly budget rollover:', error);
        }
      }

      if (smsSettings.trackingEnabled) {
        await syncPendingSmsNow();
      }
    });

    return () => subscription.remove();
  }, [db, loadAllData, smsSettings.trackingEnabled, syncPendingSmsNow]);

  // CRUD Actions
  const addExpense = useCallback(async (expense) => {
    const id = await queries.addExpense(db, expense);
    await loadAllData();
    return id;
  }, [db, loadAllData]);

  const addIncome = useCallback(async (income) => {
    const id = await queries.addIncome(db, income);
    await loadAllData();
    return id;
  }, [db, loadAllData]);

  const updateIncome = useCallback(async (id, income) => {
    await queries.updateIncome(db, id, income);
    await loadAllData();
  }, [db, loadAllData]);

  const deleteIncome = useCallback(async (id) => {
    await queries.deleteIncome(db, id);
    await loadAllData();
  }, [db, loadAllData]);

  const updateExpense = useCallback(async (id, expense) => {
    await queries.updateExpense(db, id, expense);
    await loadAllData();
  }, [db, loadAllData]);

  const deleteExpense = useCallback(async (id) => {
    await queries.deleteExpense(db, id);
    await loadAllData();
  }, [db, loadAllData]);

  const addCategory = useCallback(async (name, icon, color) => {
    const id = await queries.addCategory(db, name, icon, color);
    await loadCategories();
    return id;
  }, [db, loadCategories]);

  const deleteCategory = useCallback(async (id) => {
    await queries.deleteCategory(db, id);
    await loadCategories();
    await loadAllData();
  }, [db, loadCategories, loadAllData]);

  const saveBudget = useCallback(async (categoryId, amount) => {
    await queries.setBudget(db, categoryId, state.selectedMonth, amount);
    await loadBudgets();
  }, [db, state.selectedMonth, loadBudgets]);

  const saveTotalMonthlyBudget = useCallback(async (amount) => {
    await queries.setTotalMonthlyBudget(db, state.selectedMonth, amount);
    await Promise.all([loadTotalMonthlyBudget(), loadCarriedForwardBudget()]);
  }, [db, state.selectedMonth, loadTotalMonthlyBudget, loadCarriedForwardBudget]);

  const removeBudget = useCallback(async (categoryId) => {
    await queries.deleteBudget(db, categoryId, state.selectedMonth);
    await loadBudgets();
  }, [db, state.selectedMonth, loadBudgets]);

  const setSelectedMonth = useCallback((month) => {
    dispatch({ type: ACTIONS.SET_SELECTED_MONTH, payload: month });
  }, []);

  const setFilters = useCallback((filters) => {
    dispatch({ type: ACTIONS.SET_FILTERS, payload: filters });
  }, []);

  const clearFilters = useCallback(() => {
    dispatch({ type: ACTIONS.CLEAR_FILTERS });
  }, []);

  const clearAllUserData = useCallback(async () => {
    await queries.clearAllUserData(db);
    await loadAllData();
  }, [db, loadAllData]);

  const refreshData = useCallback(async () => {
    await loadAllData();
  }, [loadAllData]);

  return (
    <ExpenseContext.Provider
      value={{
        ...state,
        addExpense,
        addIncome,
        updateExpense,
        updateIncome,
        deleteExpense,
        deleteIncome,
        addCategory,
        deleteCategory,
        saveBudget,
        saveTotalMonthlyBudget,
        removeBudget,
        setSelectedMonth,
        setFilters,
        clearFilters,
        clearAllUserData,
        refreshData,
        syncPendingSmsNow,
        loadPendingReviewCount,
        db,
      }}
    >
      {children}
    </ExpenseContext.Provider>
  );
}

export function useExpenses() {
  const ctx = useContext(ExpenseContext);
  if (!ctx) throw new Error('useExpenses must be used within ExpenseProvider');
  return ctx;
}
