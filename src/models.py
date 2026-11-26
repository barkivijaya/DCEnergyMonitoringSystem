"""
AI Machine Learning Models for Substance Load Estimation, Forecasting, and Anomaly Detection.
Provides pure, dependency-light implementations of:
1. Standardized Linear / Ridge Soft-Sensor (virtual metrology for concentration C(t))
2. Autoregressive Multi-step Dynamic Load Forecaster for L(t + h)
3. Dynamic Statistical Process Control / EWMA Surge Anomaly Detector
4. Comprehensive evaluation metrics (RMSE, MAE, R², F1-score)
"""

import math
from typing import List, Dict, Any, Tuple, Optional

class StandardScaler:
    def __init__(self):
        self.means = []
        self.stds = []

    def fit(self, X: List[List[float]]) -> "StandardScaler":
        n_features = len(X[0])
        n_samples = len(X)
        self.means = [0.0] * n_features
        self.stds = [1.0] * n_features

        for j in range(n_features):
            col_vals = [X[i][j] for i in range(n_samples)]
            mean = sum(col_vals) / n_samples
            var = sum((v - mean) ** 2 for v in col_vals) / n_samples
            std = math.sqrt(var) if var > 1e-9 else 1.0
            self.means[j] = mean
            self.stds[j] = std
        return self

    def transform(self, X: List[List[float]]) -> List[List[float]]:
        return [
            [(X[i][j] - self.means[j]) / self.stds[j] for j in range(len(self.means))]
            for i in range(len(X))
        ]

class RidgeRegression:
    """
    Standard Regularized Linear Model solved via Batch Gradient Descent / Analytical Ridge.
    """
    def __init__(self, alpha: float = 0.05, lr: float = 0.02, max_iter: int = 1500):
        self.alpha = alpha
        self.lr = lr
        self.max_iter = max_iter
        self.weights = []
        self.bias = 0.0
        self.scaler = StandardScaler()

    def fit(self, X: List[List[float]], y: List[float]) -> "RidgeRegression":
        self.scaler.fit(X)
        X_scaled = self.scaler.transform(X)
        n_samples = len(X_scaled)
        n_features = len(X_scaled[0])

        self.weights = [0.0] * n_features
        self.bias = sum(y) / n_samples

        for _ in range(self.max_iter):
            # Compute gradients
            grad_w = [0.0] * n_features
            grad_b = 0.0

            for i in range(n_samples):
                pred = sum(X_scaled[i][j] * self.weights[j] for j in range(n_features)) + self.bias
                error = pred - y[i]
                for j in range(n_features):
                    grad_w[j] += error * X_scaled[i][j]
                grad_b += error

            # Apply gradient update with L2 regularization
            for j in range(n_features):
                self.weights[j] -= self.lr * ((grad_w[j] / n_samples) + self.alpha * self.weights[j])
            self.bias -= self.lr * (grad_b / n_samples)

        return self

    def predict(self, X: List[List[float]]) -> List[float]:
        X_scaled = self.scaler.transform(X)
        preds = []
        for row in X_scaled:
            val = sum(row[j] * self.weights[j] for j in range(len(row))) + self.bias
            preds.append(val)
        return preds

class SoftSensorConcentrationModel:
    """
    Virtual Metrology: Predicts true substance concentration C(t) [mg/L]
    using fast surrogate sensors (optical UV254, turbidity, conductivity, pH, temp).
    """
    FEATURE_NAMES = [
        "uv254", "turbidity", "conductivity", "ph", "temperature",
        "sin_hour", "cos_hour", "uv254_lag_1", "turbidity_lag_1"
    ]

    def __init__(self, alpha: float = 0.01):
        self.model = RidgeRegression(alpha=alpha, lr=0.03, max_iter=2000)

    def extract_features(self, records: List[Dict[str, Any]]) -> List[List[float]]:
        return [[float(r.get(f, 0.0)) for f in self.FEATURE_NAMES] for r in records]

    def fit(self, train_records: List[Dict[str, Any]], target_key: str = "true_concentration") -> None:
        X = self.extract_features(train_records)
        y = [float(r[target_key]) for r in train_records]
        self.model.fit(X, y)

    def predict(self, records: List[Dict[str, Any]]) -> List[float]:
        X = self.extract_features(records)
        raw_preds = self.model.predict(X)
        return [max(0.0, p) for p in raw_preds]

class SubstanceLoadForecaster:
    """
    Multi-horizon Dynamic Substance Load Predictor L(t + h).
    Uses lagged calculated load values, flow dynamics, and temporal harmonics.
    """
    def __init__(self, horizon_hours: int = 24):
        self.horizon_hours = horizon_hours
        self.models = {}

    def fit(self, records: List[Dict[str, Any]], load_key: str = "estimated_load") -> None:
        n = len(records)
        # Direct multi-step forecasting for each step in horizon
        for h in range(1, self.horizon_hours + 1):
            X, y = [], []
            for i in range(12, n - h):
                curr_load = float(records[i][load_key])
                load_lag1 = float(records[i - 1][load_key])
                load_lag2 = float(records[i - 2][load_key])
                load_lag6 = float(records[i - 6][load_key])
                curr_flow = float(records[i]["flow_rate"])
                flow_diff = float(records[i].get("flow_diff_1h", 0.0))
                # Target time hour harmonics
                target_hour = (float(records[i]["sin_hour"]) * 24 / (2 * math.pi) + h) % 24
                sin_h = math.sin(2 * math.pi * target_hour / 24.0)
                cos_h = math.cos(2 * math.pi * target_hour / 24.0)

                feature_vec = [curr_load, load_lag1, load_lag2, load_lag6, curr_flow, flow_diff, sin_h, cos_h]
                target_val = float(records[i + h][load_key])

                X.append(feature_vec)
                y.append(target_val)

            if X:
                m = RidgeRegression(alpha=0.02, lr=0.03, max_iter=800)
                m.fit(X, y)
                self.models[h] = m

    def forecast_step(self, recent_history: List[Dict[str, Any]], step: int, load_key: str = "estimated_load") -> float:
        """Forecasts load at +step hours."""
        step = min(max(1, step), self.horizon_hours)
        m = self.models.get(step, list(self.models.values())[-1])
        i = len(recent_history) - 1

        curr_load = float(recent_history[i][load_key])
        load_lag1 = float(recent_history[max(0, i - 1)][load_key])
        load_lag2 = float(recent_history[max(0, i - 2)][load_key])
        load_lag6 = float(recent_history[max(0, i - 6)][load_key])
        curr_flow = float(recent_history[i]["flow_rate"])
        flow_diff = float(recent_history[i].get("flow_diff_1h", 0.0))
        target_hour = (float(recent_history[i]["sin_hour"]) * 24 / (2 * math.pi) + step) % 24
        sin_h = math.sin(2 * math.pi * target_hour / 24.0)
        cos_h = math.cos(2 * math.pi * target_hour / 24.0)

        feature_vec = [[curr_load, load_lag1, load_lag2, load_lag6, curr_flow, flow_diff, sin_h, cos_h]]
        pred = m.predict(feature_vec)[0]
        return max(0.0, pred)

class LoadAnomalyDetector:
    """
    Dynamic Statistical Process Control (EWMA + Moving Z-Score).
    Flags sudden load surges, spills, or sensor failures in real-time.
    """
    def __init__(self, alpha_ewma: float = 0.15, threshold_sigma: float = 3.2, warmup_steps: int = 24):
        self.alpha = alpha_ewma
        self.threshold_sigma = threshold_sigma
        self.warmup_steps = warmup_steps
        self.history = []
        self.ewma = None
        self.ewma_var = None

    def detect(self, actual_load: float) -> Tuple[bool, float, float]:
        """
        Returns (is_anomaly, dynamic_upper_limit, z_score).
        """
        self.history.append(actual_load)
        if len(self.history) <= self.warmup_steps:
            mean_val = sum(self.history) / len(self.history)
            var_val = sum((x - mean_val) ** 2 for x in self.history) / len(self.history)
            self.ewma = mean_val
            self.ewma_var = max(4.0, var_val)
            limit = mean_val + self.threshold_sigma * math.sqrt(self.ewma_var)
            return False, round(limit, 2), 0.0

        curr_std = math.sqrt(max(1.0, self.ewma_var))
        diff = actual_load - self.ewma
        z_score = diff / curr_std
        upper_limit = self.ewma + (self.threshold_sigma * curr_std)

        is_anomaly = actual_load > upper_limit

        # Adaptive variance update with soft-clipping on extreme spikes
        effective_diff = min(diff, 2.5 * curr_std)
        self.ewma = self.alpha * (self.ewma + effective_diff) + (1 - self.alpha) * self.ewma
        self.ewma_var = self.alpha * (effective_diff ** 2) + (1 - self.alpha) * self.ewma_var

        return is_anomaly, round(upper_limit, 2), round(z_score, 2)

# Evaluation Metrics
def compute_metrics(y_true: List[float], y_pred: List[float]) -> Dict[str, float]:
    n = len(y_true)
    if n == 0:
        return {}
    mae = sum(abs(t - p) for t, p in zip(y_true, y_pred)) / n
    mse = sum((t - p) ** 2 for t, p in zip(y_true, y_pred)) / n
    rmse = math.sqrt(mse)

    mean_y = sum(y_true) / n
    ss_tot = sum((t - mean_y) ** 2 for t in y_true)
    ss_res = sum((t - p) ** 2 for t, p in zip(y_true, y_pred))
    r2 = 1.0 - (ss_res / ss_tot) if ss_tot > 1e-9 else 0.0

    return {
        "MAE": round(mae, 3),
        "RMSE": round(rmse, 3),
        "R2": round(r2, 4)
    }
