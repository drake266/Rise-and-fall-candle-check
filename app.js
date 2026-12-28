
const ACCOUNTS_URL = "/.netlify/functions/account";
const OTP_URL = "/.netlify/functions/otp";

// Connection state
let ws = null;
let connected = false;
let botRunning = false;
let accounts = [];

let requestId = 1;
let tickSubscriptionId = null;
let candleSubscriptionId = null;
let balanceSubscriptionId = null;

// Market state
let currentTick = null;
let previousTick = null;
let candleDirection = "WAITING";
let candleOpen = null;
let candleClose = null;
let currentMinute = null;

// Trading state
let initialStake = 0.35;
let currentStake = 0.35;
let martingaleMultiplier = 2;
let takeProfit = 5;
let martingaleLevel = 0;

let tradingPhase = "READY";
let pendingEntry = null;
let orderPending = false;

let totalTrades = 0;
let predictedWins = 0;
let predictedLosses = 0;
let actualProfit = 0;

const $ = id => document.getElementById(id);

function log(message) {
  const box = $("activityLog");
  if (!box) return;

  const time = new Date().toLocaleTimeString();

  const line = document.createElement("div");
  line.textContent = `[${time}] ${message}`;

  box.prepend(line);
}

function setStatus(message, isConnected = false) {
  const el = $("connectionStatus");
  el.textContent = message;
  el.className = isConnected
    ? "status connected"
    : "status disconnected";
}

function sendRequest(data) {
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    log("WebSocket is not connected.");
    return null;
  }

  const id = requestId++;

  ws.send(JSON.stringify({
    ...data,
    req_id: id
  }));

  return id;
}

// --------------------------------
// ACCOUNT MANAGEMENT
// --------------------------------

async function loadAccounts() {
  const select = $("accountSelect");

  select.innerHTML = '<option value="">Loading accounts...</option>';

  try {
    const response = await fetch(ACCOUNTS_URL);
    const result = await response.json();

    if (!response.ok || result.error) {
      throw new Error(result.error || "Could not load accounts.");
    }

    accounts = result.accounts || [];

    select.innerHTML = "";

    if (!accounts.length) {
      select.innerHTML =
        '<option value="">No accounts available</option>';

      log("No accounts were returned.");
      return;
    }

    accounts.forEach(account => {
      const id = account.account_id || account.loginid;

      if (!id) return;

      const type = String(account.account_type || "").toLowerCase();
      const isDemo = type === "demo" || type === "virtual";

      const option = document.createElement("option");
      option.value = id;

      option.textContent =
        `${isDemo ? "Demo" : "Real"} - ${id}`;

      option.dataset.type = isDemo ? "demo" : "real";

      select.appendChild(option);
    });

    const demoOption = [...select.options].find(
      option => option.dataset.type === "demo"
    );

    if (demoOption) {
      select.value = demoOption.value;
    }

    log("Accounts loaded successfully.");

  } catch (error) {
    select.innerHTML =
      '<option value="">Account loading failed</option>';

    log("Account error: " + error.message);
  }
}

// --------------------------------
// CONNECT TO DERIV
// --------------------------------

async function connectAccount() {
  if (connected) {
    disconnect();
    return;
  }

  const accountId = $("accountSelect").value;

  if (!accountId) {
    log("Select an account first.");
    return;
  }

  $("connectBtn").disabled = true;
  $("connectBtn").textContent = "Connecting...";

  try {
    log("Requesting secure connection...");

    const response = await fetch(OTP_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        account_id: accountId
      })
    });

    const result = await response.json();

    if (!response.ok || result.error || !result.url) {
      throw new Error(result.error || "OTP connection failed.");
    }

    ws = new WebSocket(result.url);

    ws.onopen = () => {
      connected = true;

      setStatus("Connected", true);

      $("connectBtn").textContent = "Disconnect";
      $("connectBtn").disabled = false;

      $("runBtn").disabled = false;

      log("Connected to Deriv successfully.");

      subscribeBalance();
      subscribeMarket();
    };

    ws.onmessage = event => {
      try {
        const data = JSON.parse(event.data);
        handleMessage(data);
      } catch (error) {
        log("Message processing error.");
      }
    };

    ws.onerror = () => {
      log("WebSocket connection error.");
    };

    ws.onclose = () => {
      connected = false;
      botRunning = false;
      orderPending = false;
      pendingEntry = null;

      setStatus("Disconnected", false);

      $("connectBtn").textContent = "Connect Account";
      $("connectBtn").disabled = false;

      $("runBtn").disabled = true;
      $("stopBtn").disabled = true;

      log("Connection closed.");
    };

  } catch (error) {
    log("Connection failed: " + error.message);

    $("connectBtn").textContent = "Connect Account";
    $("connectBtn").disabled = false;
  }
}

function disconnect() {
  stopBot(false);

  if (ws) {
    ws.close();
    ws = null;
  }

  connected = false;
  setStatus("Disconnected", false);

  $("connectBtn").textContent = "Connect Account";
  $("runBtn").disabled = true;
  $("stopBtn").disabled = true;

  log("Disconnected.");
}

// --------------------------------
// BALANCE
// --------------------------------

function subscribeBalance() {
  sendRequest({
    balance: 1,
    subscribe: 1
  });
}

// --------------------------------
// MARKET DATA
// --------------------------------

function subscribeMarket() {
  if (!connected) return;

  const symbol = $("symbol").value;

  tickSubscriptionId = null;
  candleSubscriptionId = null;

  currentTick = null;
  previousTick = null;

  candleDirection = "WAITING";
  candleOpen = null;
  candleClose = null;
  currentMinute = null;

  updateMarketDisplay();

  sendRequest({
    ticks_history: symbol,
    end: "latest",
    count: 2,
    style: "candles",
    granularity: 60,
    subscribe: 1
  });

  sendRequest({
    ticks: symbol,
    subscribe: 1
  });

  log("Subscribing to " + symbol + " market data.");
}

function handleTick(data) {
  if (!data.tick) return;

  const tick = data.tick;
  const price = Number(tick.quote);

  if (!Number.isFinite(price)) return;

  previousTick = currentTick;
  currentTick = price;

  updateTickDisplay(tick);

  processTradingTick(price);
}

function handleCandle(data) {
  const candle = data.ohlc;

  if (!candle) return;

  const open = Number(candle.open);
  const close = Number(candle.close);

  if (!Number.isFinite(open) || !Number.isFinite(close)) return;

  candleOpen = open;
  candleClose = close;

  if (close > open) {
    candleDirection = "RISE";
  } else if (close < open) {
    candleDirection = "FALL";
  } else {
    candleDirection = "NEUTRAL";
  }

  updateMarketDisplay();
}

function handleCandleHistory(data) {
  if (!data.candles || !data.candles.length) return;

  const candle = data.candles[data.candles.length - 1];

  candleOpen = Number(candle.open);
  candleClose = Number(candle.close);

  if (candleClose > candleOpen) {
    candleDirection = "RISE";
  } else if (candleClose < candleOpen) {
    candleDirection = "FALL";
  } else {
    candleDirection = "NEUTRAL";
  }

  updateMarketDisplay();
}

// --------------------------------
// MARKET DISPLAY
// --------------------------------

function updateTickDisplay(tick) {
  const price = Number(tick.quote);

  const digits = Number.isInteger(Number(tick.pip_size))
    ? Number(tick.pip_size)
    : 2;

  $("livePrice").textContent = price.toFixed(digits);

  const priceText = price.toFixed(digits);
  $("lastDigit").textContent = priceText.slice(-1);

  if (previousTick === null) {
    $("movement").textContent = "First tick";
  } else if (price > previousTick) {
    $("movement").textContent = "UP";
  } else if (price < previousTick) {
    $("movement").textContent = "DOWN";
  } else {
    $("movement").textContent = "UNCHANGED";
  }
}

function updateMarketDisplay() {
  $("candleDirection").textContent = candleDirection;
}

// --------------------------------
// TRADING CONTROLS
// --------------------------------

function startBot() {
  if (!connected) {
    log("Connect your account first.");
    return;
  }

  if (botRunning) return;

  initialStake = Number($("initialStake").value);
  martingaleMultiplier = Number($("multiplier").value);
  takeProfit = Number($("takeProfit").value);

  if (
    !Number.isFinite(initialStake) ||
    initialStake <= 0 ||
    !Number.isFinite(martingaleMultiplier) ||
    martingaleMultiplier < 1 ||
    !Number.isFinite(takeProfit) ||
    takeProfit < 0
  ) {
    log("Check your trading settings.");
    return;
  }

  if (actualProfit >= takeProfit && takeProfit > 0) {
    log("Take-profit target has already been reached.");
    return;
  }

  if (currentTick === null) {
    log("Waiting for live market data.");
    return;
  }

  if (candleDirection !== "RISE" &&
      candleDirection !== "FALL") {
    log("Waiting for a valid candle direction.");
    return;
  }

  currentStake = initialStake;
  martingaleLevel = 0;

  pendingEntry = null;
  orderPending = false;
  tradingPhase = "READY";

  botRunning = true;

  $("runBtn").disabled = true;
  $("stopBtn").disabled = false;

  updateTradingDisplay();

  log("Bot started. Waiting for the next tick.");
}

function stopBot(resetStake = false) {
  botRunning = false;

  pendingEntry = null;
  orderPending = false;
  tradingPhase = "READY";

  if (resetStake) {
    currentStake = initialStake;
    martingaleLevel = 0;
  }

  $("runBtn").disabled = !connected;
  $("stopBtn").disabled = true;

  updateTradingDisplay();
}

// --------------------------------
// EXACT TICK COMPARISON STRATEGY
// --------------------------------

function processTradingTick(price) {
  if (!botRunning) return;

  // Compare the next tick with the original entry tick.
  if (tradingPhase === "WAIT_COMPARE" && pendingEntry) {
    const entry = pendingEntry;

    let predictedWin = false;

    if (entry.direction === "RISE") {
      predictedWin = price > entry.price;
    } else {
      predictedWin = price < entry.price;
    }

    if (predictedWin) {
      predictedWins++;

      log(
        `${entry.direction} predicted WIN. Entry: ${entry.price}, next tick: ${price}. Bot stopped.`
      );

      pendingEntry = null;

      updateTradingDisplay();

      stopBot(true);
      return;
    }

    predictedLosses++;

    log(
      `${entry.direction} predicted LOSS. Entry: ${entry.price}, next tick: ${price}.`
    );

    pendingEntry = null;

    currentStake = Number(
      (currentStake * martingaleMultiplier).toFixed(2)
    );

    martingaleLevel++;

    tradingPhase = "SKIP_SETTLEMENT";

    updateTradingDisplay();

    log("Settlement tick skipped. Next entry will be on the following tick.");

    return;
  }

  // The comparison tick is skipped.
  // The next tick is eligible for a new trade.
  if (tradingPhase === "SKIP_SETTLEMENT") {
    tradingPhase = "READY";
  }

  if (tradingPhase !== "READY") return;

  // Prevent overlapping order requests.
  if (orderPending) {
    log("Previous order is still processing. Waiting.");
    return;
  }

  if (takeProfit > 0 && actualProfit >= takeProfit) {
    log("Take-profit target reached. Stopping.");
    stopBot(true);
    return;
  }

  let direction = candleDirection;

  if (direction !== "RISE" && direction !== "FALL") {
    log("No valid candle direction. Waiting for next tick.");
    return;
  }

  sendTrade(price, direction);
}

// --------------------------------
// DERIV PROPOSAL AND BUY
// --------------------------------

function sendTrade(entryPrice, direction) {
  if (!connected || !botRunning || orderPending) return;

  const symbol = $("symbol").value;
  const contractType = direction === "RISE" ? "CALL" : "PUT";

  pendingEntry = {
    price: entryPrice,
    direction: direction
  };

  tradingPhase = "WAIT_COMPARE";
  orderPending = true;

  const id = sendRequest({
    proposal: 1,
    amount: currentStake,
    basis: "stake",
    contract_type: contractType,
    currency: getSelectedCurrency(),
    duration: 1,
    duration_unit: "t",
    symbol: symbol
  });

  if (!id) {
    orderPending = false;
    pendingEntry = null;
    stopBot(false);
    return;
  }

  pendingProposalRequest = id;

  log(
    `Sending ${direction} trade. Stake: ${currentStake.toFixed(2)}. Trigger tick: ${entryPrice}.`
  );
}

let pendingProposalRequest = null;
let pendingBuyRequest = null;

function handleProposal(data) {
  if (!data.proposal) return;

  if (data.req_id !== pendingProposalRequest) return;

  const proposalId = data.proposal.id;

  if (!proposalId) {
    log("Proposal did not return an ID.");
    failCurrentOrder();
    return;
  }

  const id = sendRequest({
    buy: proposalId,
    price: currentStake
  });

  if (!id) {
    failCurrentOrder();
    return;
  }

  pendingProposalRequest = null;
  pendingBuyRequest = id;
}

function handleBuy(data) {
  if (!data.buy) return;

  if (data.req_id !== pendingBuyRequest) return;

  pendingBuyRequest = null;
  orderPending = false;

  const contractId = data.buy.contract_id;

  totalTrades++;

  log("Trade purchased. Contract ID: " + contractId);

  updateTradingDisplay();

  if (contractId) {
    sendRequest({
      proposal_open_contract: 1,
      contract_id: contractId,
      subscribe: 1
    });
  }
}

function failCurrentOrder() {
  log("Order failed. Bot stopped for safety.");

  pendingProposalRequest = null;
  pendingBuyRequest = null;
  orderPending = false;
  pendingEntry = null;

  stopBot(false);
}

// --------------------------------
// ACTUAL CONTRACT STATISTICS
// --------------------------------

function handleOpenContract(data) {
  const contract = data.proposal_open_contract;

  if (!contract) return;

  if (contract.is_sold || contract.status === "sold") {
    const profit = Number(contract.profit);

    if (Number.isFinite(profit)) {
      actualProfit += profit;
    }

    updateTradingDisplay();

    log(
      "Actual contract settled. Profit: " +
      (Number.isFinite(profit) ? profit.toFixed(2) : "unknown")
    );

    if (takeProfit > 0 && actualProfit >= takeProfit && botRunning) {
      log("Actual take-profit target reached.");
      stopBot(true);
    }
  }
}

function getSelectedCurrency() {
  const selected = accounts.find(account =>
    (account.account_id || account.loginid) === $("accountSelect").value
  );

  return selected && selected.currency
    ? selected.currency
    : "USD";
}

// --------------------------------
// MESSAGE HANDLER
// --------------------------------

function handleMessage(data) {
  if (data.error) {
    log("Deriv error: " + data.error.message);

    if (
      data.req_id === pendingProposalRequest ||
      data.req_id === pendingBuyRequest
    ) {
      failCurrentOrder();
    }

    return;
  }

  if (data.msg_type === "balance" && data.balance) {
    const balance = Number(data.balance.balance);
    const currency = data.balance.currency || "";

    $("balance").textContent =
      Number.isFinite(balance)
        ? `${currency} ${balance.toFixed(2)}`
        : "--";

    if (data.subscription) {
      balanceSubscriptionId = data.subscription.id;
    }
  }

  if (data.msg_type === "tick") {
    if (data.subscription) {
      tickSubscriptionId = data.subscription.id;
    }

    handleTick(data);
  }

  if (data.msg_type === "candles") {
    handleCandleHistory(data);
  }

  if (data.msg_type === "ohlc") {
    if (data.subscription) {
      candleSubscriptionId = data.subscription.id;
    }

    handleCandle(data);
  }

  if (data.msg_type === "proposal") {
    handleProposal(data);
  }

  if (data.msg_type === "buy") {
    handleBuy(data);
  }

  if (data.msg_type === "proposal_open_contract") {
    handleOpenContract(data);
  }
}

// --------------------------------
// DISPLAY STATISTICS
// --------------------------------

function updateTradingDisplay() {
  $("currentStake").textContent =
    "$" + currentStake.toFixed(2);

  $("martingaleLevel").textContent = martingaleLevel;

  $("totalTrades").textContent = totalTrades;
  $("wins").textContent = predictedWins;
  $("losses").textContent = predictedLosses;

  $("profit").textContent =
    "$" + actualProfit.toFixed(2);
}

// --------------------------------
// RESET
// --------------------------------

function resetBot() {
  stopBot(true);

  totalTrades = 0;
  predictedWins = 0;
  predictedLosses = 0;
  actualProfit = 0;

  currentStake = Number($("initialStake").value) || 0.35;
  initialStake = currentStake;

  martingaleLevel = 0;

  updateTradingDisplay();

  log("Bot statistics and stake reset.");
}

// --------------------------------
// EVENT LISTENERS
// --------------------------------

$("connectBtn").addEventListener("click", connectAccount);

$("runBtn").addEventListener("click", startBot);

$("stopBtn").addEventListener("click", () => {
  stopBot(false);
  log("Bot manually stopped.");
});

$("resetBtn").addEventListener("click", resetBot);

$("symbol").addEventListener("change", () => {
  if (botRunning) {
    stopBot(false);
    log("Bot stopped because the market was changed.");
  }

  if (connected) {
    subscribeMarket();
  }
});

$("initialStake").addEventListener("change", () => {
  if (!botRunning) {
    const value = Number($("initialStake").value);

    if (Number.isFinite(value) && value > 0) {
      initialStake = value;
      currentStake = value;
      updateTradingDisplay();
    }
  }
});

// --------------------------------
// INITIALIZE
// --------------------------------

updateTradingDisplay();
setStatus("Disconnected", false);

$("runBtn").disabled = true;
$("stopBtn").disabled = true;

loadAccounts();

log("Deriv Trading Bot initialized.");
