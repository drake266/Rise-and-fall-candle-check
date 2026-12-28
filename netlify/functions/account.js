
exports.handler = async (event) => {
  const headers = {
    "Content-Type": "application/json",
    "Cache-Control": "no-store"
  };

  const respond = (statusCode, body) => ({
    statusCode,
    headers,
    body: JSON.stringify(body)
  });

  if (event.httpMethod !== "GET") {
    return respond(405, { error: "Method not allowed" });
  }

  const token = process.env.DERIV_PAT;
  const appId = process.env.DERIV_APP_ID;

  if (!token || !appId) {
    return respond(500, {
      error: "Missing Deriv configuration."
    });
  }

  try {
    const response = await fetch(
      "https://api.derivws.com/trading/v1/options/accounts",
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          "Deriv-App-ID": appId,
          Accept: "application/json"
        }
      }
    );

    const result = await response.json();

    if (!response.ok) {
      return respond(response.status, {
        error: result.errors?.[0]?.message ||
          "Could not load Deriv accounts."
      });
    }

    const data = result.data;

    const accounts = Array.isArray(data)
      ? data
      : data?.accounts || [];

    const demoAccounts = accounts
      .filter(account =>
        String(account.account_type || "").toLowerCase() === "demo"
      )
      .map(account => ({
        account_id: account.account_id,
        account_type: "demo",
        currency: account.currency
      }));

    return respond(200, {
      accounts: demoAccounts
    });

  } catch (error) {
    return respond(500, {
      error: "Unable to connect to Deriv."
    });
  }
};
