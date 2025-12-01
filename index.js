import React, { useState, useEffect, useCallback } from 'react';
import { initializeApp } from 'firebase/app';
import { getAuth, signInAnonymously, signInWithCustomToken, onAuthStateChanged } from 'firebase/auth';
import { getFirestore, doc, collection, setDoc, query, where, getDocs } from 'firebase/firestore';
import { Loader2, Upload, Search, MessageSquare } from 'lucide-react';

// --- Global Firebase and API Configuration (Provided by Canvas) ---
const appId = typeof __app_id !== 'undefined' ? __app_id : 'log-assistant-default';
const firebaseConfig = typeof __firebase_config !== 'undefined' ? JSON.parse(__firebase_config) : null;
const initialAuthToken = typeof __initial_auth_token !== 'undefined' ? __initial_auth_token : null;
const apiKey = ""; // API key is handled by the environment

const GEMINI_MODEL = "gemini-2.5-flash-preview-09-2025";
const MAX_LOG_CONTEXT_LENGTH = 15000; // Max characters of log data to send per query

// Helper to handle API call with exponential backoff
const fetchWithBackoff = async (url, options, maxRetries = 5) => {
    for (let i = 0; i < maxRetries; i++) {
        try {
            const response = await fetch(url, options);
            if (response.ok) return response;
            if (response.status === 429 && i < maxRetries - 1) {
                const delay = Math.pow(2, i) * 1000 + Math.random() * 1000;
                console.warn(`Rate limit hit (429). Retrying in ${delay.toFixed(0)}ms...`);
                await new Promise(resolve => setTimeout(resolve, delay));
                continue;
            }
            throw new Error(`HTTP error! Status: ${response.status}`);
        } catch (error) {
            if (i === maxRetries - 1) {
                console.error("API call failed after multiple retries:", error);
                throw error;
            }
        }
    }
    throw new Error("Failed to fetch due to unknown error.");
};

// --- Main React Component ---
const App = () => {
    const [db, setDb] = useState(null);
    const [auth, setAuth] = useState(null);
    const [userId, setUserId] = useState(null);
    const [isAuthReady, setIsAuthReady] = useState(false);

    const [logs, setLogs] = useState([]);
    const [selectedFileName, setSelectedFileName] = useState('');
    const [userQuery, setUserQuery] = useState('');
    const [llmResponse, setLlmResponse] = useState('');
    const [isLoading, setIsLoading] = useState(false);
    const [errorMessage, setErrorMessage] = useState('');

    // 1. Firebase Initialization and Authentication
    useEffect(() => {
        if (!firebaseConfig) {
            setErrorMessage("Firebase configuration is missing.");
            return;
        }

        const app = initializeApp(firebaseConfig);
        const firestore = getFirestore(app);
        const authentication = getAuth(app);

        setDb(firestore);
        setAuth(authentication);

        const unsubscribe = onAuthStateChanged(authentication, async (user) => {
            if (!user) {
                try {
                    // Sign in using the custom token if available, otherwise anonymously
                    if (initialAuthToken) {
                        await signInWithCustomToken(authentication, initialAuthToken);
                    } else {
                        await signInAnonymously(authentication);
                    }
                } catch (error) {
                    console.error("Authentication failed:", error);
                    setErrorMessage("Authentication failed. Cannot access log data.");
                }
            }
            setUserId(authentication.currentUser?.uid || 'anonymous');
            setIsAuthReady(true);
        });

        return () => unsubscribe();
    }, []);

    // 2. Fetch Logs on Auth Ready
    const fetchLogs = useCallback(async () => {
        if (!db || !userId) return;

        const logCollectionRef = collection(db, `artifacts/${appId}/users/${userId}/log_entries`);

        try {
            // Using getDocs for a one-time fetch on load
            const q = query(logCollectionRef);
            const snapshot = await getDocs(q);
            
            const fetchedLogs = snapshot.docs.map(doc => ({
                id: doc.id,
                ...doc.data()
            }));

            // Assuming only one log file is active at a time for simplicity
            if (fetchedLogs.length > 0) {
                setLogs(fetchedLogs[0].entries || []);
                setSelectedFileName(fetchedLogs[0].fileName || 'Previously Uploaded Log');
            } else {
                setLogs([]);
                setSelectedFileName('');
            }
        } catch (error) {
            console.error("Error fetching logs from Firestore:", error);
            setErrorMessage("Could not load previous logs.");
        }
    }, [db, userId]);

    useEffect(() => {
        if (isAuthReady) {
            fetchLogs();
        }
    }, [isAuthReady, fetchLogs]);


    // 3. Log Upload and Storage
    const handleFileUpload = (event) => {
        setErrorMessage('');
        const file = event.target.files[0];
        if (!file) return;

        const reader = new FileReader();
        reader.onload = async (e) => {
            const content = e.target.result;
            const lines = content.split('\n').filter(line => line.trim() !== '');

            // Simple log entry parsing (simulating a complex system)
            const logEntries = lines.map((line, index) => ({
                id: index,
                text: line,
            }));

            setSelectedFileName(file.name);
            setLogs(logEntries);

            if (db && userId) {
                try {
                    const docRef = doc(db, `artifacts/${appId}/users/${userId}/log_entries`, 'current_log');
                    await setDoc(docRef, {
                        fileName: file.name,
                        uploadDate: new Date().toISOString(),
                        // Store the log entries. Firestore allows up to 1MB per document.
                        // For large logs, this needs a chunking solution in a real app.
                        // We will store the full array for this simple example.
                        entries: logEntries.slice(0, 1000) // Limit to first 1000 entries for safety
                    });
                } catch (error) {
                    console.error("Error saving logs to Firestore:", error);
                    setErrorMessage("Error saving log data. Data is only available for this session.");
                }
            } else {
                setErrorMessage("Firebase is not ready. Log data is only available for this session.");
            }
        };
        reader.readAsText(file);
    };

    // 4. LLM Query Submission and RAG Simulation
    const handleQuerySubmit = async (e) => {
        e.preventDefault();
        if (!userQuery.trim() || logs.length === 0) {
            setErrorMessage("Please upload logs and enter a question.");
            return;
        }

        setIsLoading(true);
        setLlmResponse('');
        setErrorMessage('');

        try {
            // --- Simplified RAG (Retrieval Augmented Generation) Simulation ---
            // 1. Context Retrieval: Take the most recent log entries up to MAX_LOG_CONTEXT_LENGTH.
            const logContext = logs
                .map(l => l.text)
                .slice(-200) // Take up to the last 200 lines (arbitrary limit for context size)
                .join('\n');

            const fullContext = logContext.substring(logContext.length - MAX_LOG_CONTEXT_LENGTH);
            const contextText = fullContext.length < logContext.length
                ? `(Truncated context: showing last ${fullContext.split('\n').length} lines)\n\n${fullContext}`
                : fullContext;

            // 2. System Instruction (The Analyst Persona)
            const systemPrompt = `You are a world-class Log Analysis Assistant. Your task is to analyze the provided log data and answer the user's query professionally.
            
            **Instructions:**
            1.  Be concise and specific.
            2.  If you identify an error or unusual pattern, quote the relevant log lines directly.
            3.  If the answer cannot be found in the provided logs, state this clearly.`;

            // 3. User Query with Context
            const userPrompt = `Analyze the following logs and answer my question: "${userQuery}"

            --- LOG DATA ---
            ${contextText}
            --- END OF LOG DATA ---
            `;

            // 4. Gemini API Call
            const apiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${apiKey}`;
            const payload = {
                contents: [{ parts: [{ text: userPrompt }] }],
                systemInstruction: { parts: [{ text: systemPrompt }] },
            };

            const response = await fetchWithBackoff(apiUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });

            const result = await response.json();

            const text = result.candidates?.[0]?.content?.parts?.[0]?.text || "Could not generate a response.";
            setLlmResponse(text);

        } catch (error) {
            console.error("Gemini API Error:", error);
            setErrorMessage("Failed to get response from the AI assistant. Check console for details.");
        } finally {
            setIsLoading(false);
        }
    };


    // --- UI Structure ---
    if (!isAuthReady) {
        return (
            <div className="flex items-center justify-center min-h-screen bg-gray-50">
                <Loader2 className="w-8 h-8 animate-spin text-indigo-500" />
                <span className="ml-3 text-lg font-medium text-gray-700">Initializing Assistant...</span>
            </div>
        );
    }

    return (
        <div className="p-4 sm:p-8 max-w-4xl mx-auto bg-white min-h-screen font-sans">
            <header className="mb-8 border-b pb-4">
                <h1 className="text-3xl font-bold text-gray-800 flex items-center">
                    <MessageSquare className="w-6 h-6 mr-2 text-indigo-500" />
                    LLM Log Search Assistant
                </h1>
                <p className="text-gray-500">Upload a log file and ask the AI to analyze it.</p>
            </header>

            {errorMessage && (
                <div className="bg-red-100 border border-red-400 text-red-700 px-4 py-3 rounded-lg relative mb-4">
                    <strong className="font-bold">Error:</strong>
                    <span className="block sm:inline ml-2">{errorMessage}</span>
                </div>
            )}

            {/* Log Upload Section */}
            <div className="mb-8 p-6 bg-gray-50 border border-gray-200 rounded-xl shadow-sm">
                <h2 className="text-xl font-semibold text-gray-700 mb-4">1. Upload Log File</h2>
                <label className="flex items-center justify-center w-full h-24 border-2 border-dashed border-indigo-300 rounded-lg cursor-pointer bg-white hover:bg-indigo-50 transition duration-150">
                    <div className="flex flex-col items-center justify-center pt-5 pb-6">
                        <Upload className="w-6 h-6 mb-2 text-indigo-500" />
                        <p className="mb-2 text-sm text-gray-500">
                            <span className="font-semibold">Click to upload</span> or drag and drop
                        </p>
                        <p className="text-xs text-gray-500">(.txt, .log files)</p>
                    </div>
                    <input type="file" className="hidden" accept=".log, .txt" onChange={handleFileUpload} />
                </label>
                {selectedFileName && (
                    <p className="mt-3 text-sm text-green-700 font-medium">
                        ✅ Log Loaded: <span className="text-gray-800">{selectedFileName}</span> ({logs.length} entries)
                    </p>
                )}
                <p className="text-xs text-gray-400 mt-2">
                    *Logs are saved to your private Firestore collection for persistence.
                </p>
            </div>

            {/* Query Section */}
            <div className="p-6 bg-white border border-gray-200 rounded-xl shadow-lg">
                <h2 className="text-xl font-semibold text-gray-700 mb-4">2. Ask the Assistant</h2>
                <form onSubmit={handleQuerySubmit} className="flex flex-col space-y-4">
                    <textarea
                        className="w-full p-3 border border-gray-300 rounded-lg focus:ring-indigo-500 focus:border-indigo-500 transition duration-150"
                        rows="3"
                        placeholder="e.g., 'Why did the service fail around 3 PM today?' or 'Show unusual patterns in user requests.'"
                        value={userQuery}
                        onChange={(e) => setUserQuery(e.target.value)}
                        disabled={logs.length === 0 || isLoading}
                    />
                    <button
                        type="submit"
                        className={`px-4 py-2 rounded-lg font-semibold text-white transition duration-200 flex items-center justify-center ${
                            logs.length === 0 || isLoading
                                ? 'bg-indigo-300 cursor-not-allowed'
                                : 'bg-indigo-600 hover:bg-indigo-700 shadow-md hover:shadow-lg'
                        }`}
                        disabled={logs.length === 0 || isLoading}
                    >
                        {isLoading ? (
                            <>
                                <Loader2 className="w-5 h-5 mr-2 animate-spin" />
                                Analyzing Logs...
                            </>
                        ) : (
                            <>
                                <Search className="w-5 h-5 mr-2" />
                                Get Analysis
                            </>
                        )}
                    </button>
                </form>
            </div>

            {/* Results Section */}
            {llmResponse && (
                <div className="mt-8 p-6 bg-indigo-50 border border-indigo-200 rounded-xl shadow-lg">
                    <h2 className="text-xl font-semibold text-indigo-800 mb-4 flex items-center">
                        <MessageSquare className="w-5 h-5 mr-2" />
                        AI Analysis Result
                    </h2>
                    <div className="prose max-w-none p-4 bg-white rounded-lg border border-gray-100 shadow-inner">
                        <p className="whitespace-pre-wrap text-gray-700">{llmResponse}</p>
                    </div>
                </div>
            )}
            
            {/* User ID for Context */}
            <div className="mt-8 text-xs text-gray-400 text-center">
                User ID: {userId}
            </div>
        </div>
    );
};

export default App;