import { createServerClient } from "@supabase/ssr";
import { isAuthRetryableFetchError } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";

// Con la sesión vencida y Supabase caído, supabase-js reintenta ~25 s y Vercel
// corta antes con un 504. Este tope cubre todas las consultas del middleware.
const SUPABASE_DEADLINE_MS = 8_000;

const UNAVAILABLE_HTML = `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Servicio no disponible</title>
<style>
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#000;color:#fff;font-family:system-ui,sans-serif;text-align:center}
main{padding:24px;max-width:360px}
p{color:#a3a3a3;line-height:1.5}
a{display:inline-block;margin-top:8px;padding:12px 20px;border-radius:8px;background:#fff;color:#000;text-decoration:none;font-weight:600}
</style>
</head>
<body><main>
<h1>Servicio no disponible</h1>
<p>No pudimos conectar con el sistema. Intenta de nuevo en unos minutos.</p>
<a href="">Reintentar</a>
</main></body>
</html>`;

function serviceUnavailable(request: NextRequest, sessionResponse: NextResponse) {
  const init = {
    status: 503,
    headers: { "Retry-After": "60", "Cache-Control": "no-store" },
  };
  const response = request.nextUrl.pathname.startsWith("/api")
    ? NextResponse.json({ error: "Servicio no disponible" }, init)
    : new NextResponse(UNAVAILABLE_HTML, {
        ...init,
        headers: { ...init.headers, "Content-Type": "text/html; charset=utf-8" },
      });

  // Si la sesión alcanzó a renovarse, conservar las cookies nuevas
  sessionResponse.cookies.getAll().forEach((cookie) => response.cookies.set(cookie));
  return response;
}

export async function updateSession(request: NextRequest) {
  let supabaseResponse = NextResponse.next({
    request,
  });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          );
          supabaseResponse = NextResponse.next({
            request,
          });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  const deadline = new Promise<null>((resolve) =>
    setTimeout(() => resolve(null), SUPABASE_DEADLINE_MS)
  );

  const auth = await Promise.race([supabase.auth.getUser(), deadline]);

  // Una falla de red no significa "sin sesión": no mandar al login
  if (!auth || isAuthRetryableFetchError(auth.error)) {
    return serviceUnavailable(request, supabaseResponse);
  }

  const { user } = auth.data;

  const pathname = request.nextUrl.pathname;

  // Route classification
  const isAuthPage = pathname.startsWith("/login");
  const isApiRoute = pathname.startsWith("/api");
  const isAdminRoute = pathname.startsWith("/admin");
  const isTrainerRoute = pathname.startsWith("/trainer");
  const isPanelSelector = pathname === "/";
  // Rutas públicas: /[slug]/register (sin autenticación requerida)
  const isPublicRegisterRoute = /^\/[^/]+\/register(\/.*)?$/.test(pathname);

  // Skip middleware for API routes and static files
  if (isApiRoute) {
    return supabaseResponse;
  }

  // Rutas públicas: pasar sin verificar auth
  if (isPublicRegisterRoute) {
    return supabaseResponse;
  }

  // Redirect unauthenticated users to login (except if already on login)
  if (!user && !isAuthPage) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    return NextResponse.redirect(url);
  }

  // Redirect authenticated users away from login — la raíz "/" maneja el redirect inteligente por slug/rol
  if (user && isAuthPage) {
    const url = request.nextUrl.clone();
    url.pathname = "/";
    return NextResponse.redirect(url);
  }

  // For authenticated users on admin/trainer routes, verify they have a staff record
  if (user && (isAdminRoute || isTrainerRoute)) {
    const staffResult = await Promise.race([
      supabase
        .from("establishment_users")
        .select("role")
        .or(`user_id.eq.${user.id},email.eq.${user.email}`)
        .single(),
      deadline,
    ]);

    // status 0: la petición no llegó a Supabase
    if (!staffResult || staffResult.status === 0 || staffResult.status >= 500) {
      return serviceUnavailable(request, supabaseResponse);
    }

    const { data: staff } = staffResult;

    // No staff record - redirect to panel selector (will show error there)
    if (!staff) {
      if (!isPanelSelector) {
        const url = request.nextUrl.clone();
        url.pathname = "/";
        return NextResponse.redirect(url);
      }
      return supabaseResponse;
    }

    // For admin routes, verify admin role
    if (isAdminRoute && staff.role !== "admin") {
      const url = request.nextUrl.clone();
      url.pathname = "/trainer";
      return NextResponse.redirect(url);
    }
  }

  return supabaseResponse;
}
