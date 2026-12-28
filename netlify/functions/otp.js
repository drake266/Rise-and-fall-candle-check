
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

  if (event.httpMethod !== "POST") {
    return respond(405, {
      error: "Method not allowed."
    });
  }

  const token = process.env.DERIV_PAT;
  const appId = process.env.DERIV_APP_ID;

  if (!token || !appId) {
    return respond(500, {
      error: "Missing Deriv configuration."
    });
  }

  let accountId;

  try {
    const body = JSON.parse(event.body || "{}");
    accountId = body.account_id;
  } catch {
    return respond(400, {
      error: "Invalid request."
    });
  }

  if (
    typeof accountId !== "string" ||
    !/^[A-Za-z0-9]+$/.test(accountId)
  ) {
    return respond(400, {
      error: "Invalid account ID."
    });
  }

  try {
    const apiHeaders = {
      Authorization: `Bearer ${token}`,
      "Deriv-App-ID": appId,
      Accept: "application/json"
    };

    const base =
      "https://api.derivws.com/trading/v1/options/accounts";

    // Verify that the selected account is a demo account.
    const accountsResponse = await fetch(base, {
      headers: apiHeaders
    });

    if (!accountsResponse.ok) {
      return respond(502, {
        error: "Could not verify the Deriv account."
      });
    }

    const accountsResult = await accountsResponse.json();

    const accounts = Array.isArray(accountsResult.data)
      ? accountsResult.data
      : accountsResult.data?.accounts || [];

    const account = accounts.find(
      item => item.account_id === accountId
    );

    if (
      !account ||
      String(account.account_type).toLowerCase() !== "demo"
    ) {
      return respond(403, {
        error: "Only demo accounts are allowed."
      });
    }

    const response = await fetch(
      `${base}/${encodeURIComponent(accountId)}/otp`,
      {
        method: "POST",
        headers: apiHeaders
      }
    );

    const result = await response.json();

    if (!response.ok || !result.data?.url) {
      return respond(502, {
        error: "Deriv OTP request failed."
      });
    }

    return respond(200, {
      url: result.data.url
    });

  } catch {
    return respond(500, {
      error: "Unable to connect to Deriv."
    });
  }
};
