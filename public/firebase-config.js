// Firebase & Google Authentication Configuration for VoltGuard AI™
// Project: dcengsys
const firebaseConfig = {
  // If you have your Web API Key from Firebase Console (Project Settings -> General -> Web App), paste it here:
  apiKey: "AIzaSy_REPLACE_WITH_YOUR_FIREBASE_WEB_API_KEY",
  authDomain: "dcengsys.firebaseapp.com",
  projectId: "dcengsys",
  storageBucket: "dcengsys.appspot.com",
  messagingSenderId: "101050151029",
  appId: "1:101050151029:web:voltguard",
  firestoreBaseUrl: "https://firestore.googleapis.com/v1/projects/dcengsys/databases/(default)/documents",
  deviceId: "esp32_meter_01",
  renderBackendUrl: "https://voltguard-backend-cr1t.onrender.com"
};

const isFirebaseConfigured = () => true;
