using AIFit.Application.Common;
using AIFit.Application.DTOs;
using AIFit.Domain.Entities;
using Microsoft.EntityFrameworkCore;

namespace AIFit.Application.Services;

public interface IAuthService
{
    Task<AuthResponse> RegisterAsync(RegisterRequest request);
    Task<AuthResponse> LoginAsync(LoginRequest request);
    Task<AuthResponse> RefreshAsync(RefreshRequest request);
    Task<UserDto> GetMeAsync(int userId);
    Task<UserDto> UpdateProfileAsync(int userId, UpdateProfileRequest request);
    Task ChangePasswordAsync(int userId, ChangePasswordRequest request);
}

public class AuthService : IAuthService
{
    private readonly DbContext _db;
    private readonly ITokenService _tokenService;
    private readonly ILogService _logs;

    // Application layer only depends on the EF Core abstraction; the concrete
    // AifitDbContext is registered in the API composition root.
    // ★ SỬA 1: constructor thêm tham số ILogService logs (cuối danh sách) + gán _logs
    public AuthService(DbContext db, ITokenService tokenService, ILogService logs)
    {
        _db = db;
        _tokenService = tokenService;
        _logs = logs;
    }

    public async Task<AuthResponse> RegisterAsync(RegisterRequest request)
    {
        var email = request.Email.Trim().ToLowerInvariant();

        var exists = await _db.Set<User>().AnyAsync(u => u.Email == email);
        if (exists)
        {
            throw ApiException.Conflict("This email is already registered.");
        }

        var user = new User
        {
            Email = email,
            PasswordHash = BCrypt.Net.BCrypt.HashPassword(request.Password),
            FullName = request.FullName.Trim(),
            Role = Domain.Enums.UserRole.Trainee,
            Gender = request.Gender,
            HeightCm = request.HeightCm,
            WeightKg = request.WeightKg,
            CreatedAt = DateTime.UtcNow
        };

        _db.Set<User>().Add(user);
        await _db.SaveChangesAsync();

        // ★ SỬA 2 (bonus): log đăng ký tài khoản mới
        await _logs.WriteAsync("Info", "AuthRegister", "Đăng ký tài khoản mới", userEmail: email);

        return await IssueTokensAsync(user);
    }

    public async Task<AuthResponse> LoginAsync(LoginRequest request)
    {
        var email = request.Email.Trim().ToLowerInvariant();
        var user = await _db.Set<User>().FirstOrDefaultAsync(u => u.Email == email);

        if (user == null || !BCrypt.Net.BCrypt.Verify(request.Password, user.PasswordHash))
        {
            // ★ SỬA 3: log login sai (trước khi throw) — email sai cũng log được nhờ biến email
            await _logs.WriteAsync("Warning", "AuthFailedLogin", "Đăng nhập sai email hoặc mật khẩu", userEmail: email);
            throw ApiException.Unauthorized();
        }

        if (!user.IsActive)
        {
            // ★ SỬA 4: log tài khoản bị vô hiệu hoá cố đăng nhập
            await _logs.WriteAsync("Warning", "AuthBlocked", "Tài khoản bị vô hiệu hoá cố gắng đăng nhập", userEmail: email);
            throw ApiException.Forbidden("This account has been deactivated. Please contact the administrator.");
        }

        // ★ SỬA 5: log đăng nhập thành công
        await _logs.WriteAsync("Info", "AuthLogin", "Đăng nhập thành công", userEmail: email);

        return await IssueTokensAsync(user);
    }

    public async Task<AuthResponse> RefreshAsync(RefreshRequest request)
    {
        var stored = await _db.Set<RefreshToken>()
            .Include(t => t.User)
            .FirstOrDefaultAsync(t => t.Token == request.RefreshToken);

        if (stored == null || !stored.IsActive)
        {
            throw ApiException.Unauthorized("Refresh token is invalid or expired. Please log in again.");
        }

        // Rotation: revoke the old token and issue a fresh pair.
        stored.RevokedAt = DateTime.UtcNow;

        var (accessToken, expiresAt) = _tokenService.CreateAccessToken(stored.User);
        var newRefresh = _tokenService.CreateRefreshToken();

        _db.Set<RefreshToken>().Add(new RefreshToken
        {
            UserId = stored.UserId,
            Token = newRefresh,
            ExpiresAt = DateTime.UtcNow.AddDays(RefreshTokenDays),
            CreatedAt = DateTime.UtcNow
        });

        await _db.SaveChangesAsync();

        return new AuthResponse
        {
            AccessToken = accessToken,
            AccessTokenExpiresAt = expiresAt,
            RefreshToken = newRefresh,
            User = ToDto(stored.User)
        };
    }

    public async Task<UserDto> GetMeAsync(int userId)
    {
        var user = await _db.Set<User>().FirstOrDefaultAsync(u => u.Id == userId)
            ?? throw ApiException.NotFound("User not found.");
        return ToDto(user);
    }

    public async Task<UserDto> UpdateProfileAsync(int userId, UpdateProfileRequest request)
    {
        var user = await _db.Set<User>().FirstOrDefaultAsync(u => u.Id == userId)
            ?? throw ApiException.NotFound("User not found.");

        user.FullName = request.FullName.Trim();
        user.Gender = request.Gender;
        user.HeightCm = request.HeightCm;
        user.WeightKg = request.WeightKg;
        user.UpdatedAt = DateTime.UtcNow;

        await _db.SaveChangesAsync();
        return ToDto(user);
    }
        public async Task ChangePasswordAsync(int userId, ChangePasswordRequest request)
    {
        var user = await _db.Set<User>().FirstOrDefaultAsync(u => u.Id == userId)
            ?? throw ApiException.NotFound("User not found.");

        if (!BCrypt.Net.BCrypt.Verify(request.CurrentPassword, user.PasswordHash))
        {
            // Chú ý: trả 400 chứ KHÔNG trả 401 — nếu trả 401 thì api.ts sẽ tưởng
            // phiên hết hạn và tự đăng xuất người dùng chỉ vì gõ sai mật khẩu hiện tại.
            throw ApiException.BadRequest("Mật khẩu hiện tại không đúng.");
        }

        if (request.NewPassword != request.ConfirmNewPassword)
        {
            throw ApiException.BadRequest("Mật khẩu mới và ô nhập lại chưa giống nhau.");
        }

        user.PasswordHash = BCrypt.Net.BCrypt.HashPassword(request.NewPassword);
        user.UpdatedAt = DateTime.UtcNow;

        // Đăng xuất mọi thiết bị: thu hồi toàn bộ refresh token còn hiệu lực.
        var tokens = await _db.Set<RefreshToken>()
            .Where(t => t.UserId == userId && t.RevokedAt == null)
            .ToListAsync();
        foreach (var t in tokens)
        {
            t.RevokedAt = DateTime.UtcNow;
        }

        await _db.SaveChangesAsync();
    }

    private async Task<AuthResponse> IssueTokensAsync(User user)
    {
        var (accessToken, expiresAt) = _tokenService.CreateAccessToken(user);
        var refresh = _tokenService.CreateRefreshToken();

        _db.Set<RefreshToken>().Add(new RefreshToken
        {
            UserId = user.Id,
            Token = refresh,
            ExpiresAt = DateTime.UtcNow.AddDays(RefreshTokenDays),
            CreatedAt = DateTime.UtcNow
        });

        await _db.SaveChangesAsync();

        return new AuthResponse
        {
            AccessToken = accessToken,
            AccessTokenExpiresAt = expiresAt,
            RefreshToken = refresh,
            User = ToDto(user)
        };
    }

    private static int RefreshTokenDays => 30;

    private static UserDto ToDto(User u) => new()
    {
        Id = u.Id,
        Email = u.Email,
        FullName = u.FullName,
        Role = u.Role,
        Gender = u.Gender,
        HeightCm = u.HeightCm,
        WeightKg = u.WeightKg,
        CreatedAt = u.CreatedAt
    };
}