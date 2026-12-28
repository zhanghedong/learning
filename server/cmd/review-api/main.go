package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"review/server/internal/api"
	"strings"
	"syscall"
	"time"
)

func env(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}
func run() error {
	if len(os.Args) > 1 && os.Args[1] == "publish-android" {
		if len(os.Args) != 4 {
			return errors.New("usage: review-api publish-android APK_PATH NOTES")
		}
		cfg := api.Config{
			AndroidReleaseDir: os.Getenv("REVIEW_ANDROID_RELEASE_DIR"),
			AndroidBuildTools: os.Getenv("REVIEW_ANDROID_BUILD_TOOLS"),
		}
		if os.Getenv("OSS_BUCKET") != "" {
			cfg.OSS = &api.OSSConfig{
				Endpoint:           os.Getenv("OSS_ENDPOINT"),
				InternalEndpoint:   os.Getenv("OSS_INTERNAL_ENDPOINT"),
				Bucket:             os.Getenv("OSS_BUCKET"),
				AccessKeyID:        os.Getenv("OSS_ACCESS_KEY_ID"),
				AccessKeySecret:    os.Getenv("OSS_ACCESS_KEY_SECRET"),
				PublicBaseURL:      os.Getenv("OSS_PUBLIC_BASE_URL"),
				APKDownloadBaseURL: os.Getenv("OSS_APK_DOWNLOAD_BASE_URL"),
			}
		}
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
		defer cancel()
		rel, err := api.PublishAndroidReleaseFile(ctx, cfg, os.Args[2], os.Args[3])
		if err != nil {
			return err
		}
		out, err := json.MarshalIndent(rel, "", "  ")
		if err != nil {
			return err
		}
		fmt.Println(string(out))
		return nil
	}
	db, err := api.Open(env("REVIEW_DB", "data/review.db"))
	if err != nil {
		return err
	}
	defer db.Close()
	if len(os.Args) > 1 && os.Args[1] == "create-user" {
		mustChange := os.Getenv("REVIEW_BOOTSTRAP_MUST_CHANGE") != "0"
		role := env("REVIEW_BOOTSTRAP_ROLE", "student")
		err = api.CreateUserWithRole(context.Background(), db, os.Getenv("REVIEW_BOOTSTRAP_IDENTIFIER"), os.Getenv("REVIEW_BOOTSTRAP_PASSWORD"), mustChange, role)
		if err == nil && mustChange {
			slog.Info("account created; password change required on first login", "role", role)
		} else if err == nil {
			slog.Info("account created", "role", role)
		}
		return err
	}
	if len(os.Args) > 1 && os.Args[1] == "set-role" {
		if len(os.Args) != 4 {
			return errors.New("usage: review-api set-role IDENTIFIER parent|student")
		}
		if err = api.SetUserRole(context.Background(), db, os.Args[2], os.Args[3]); err == nil {
			slog.Info("account role updated", "role", os.Args[3])
		}
		return err
	}
	if len(os.Args) > 1 && os.Args[1] == "set-private-chat-operator" {
		if len(os.Args) != 4 || (os.Args[3] != "grant" && os.Args[3] != "revoke") {
			return errors.New("usage: review-api set-private-chat-operator IDENTIFIER grant|revoke")
		}
		grant := os.Args[3] == "grant"
		if err = api.SetPrivateChatOperator(context.Background(), db, os.Args[2], grant); err == nil {
			slog.Info("private chat operator updated", "grant", grant)
		}
		return err
	}
	if len(os.Args) > 1 && os.Args[1] == "backup" {
		if len(os.Args) != 3 {
			return errors.New("usage: review-api backup ABSOLUTE_DESTINATION")
		}
		return api.Backup(context.Background(), db, os.Args[2])
	}
	config := api.Config{
		CodeSecret:        os.Getenv("REVIEW_CODE_SECRET"),
		AIWorkerSecret:    os.Getenv("AI_WORKER_SECRET"),
		AndroidReleaseDir: os.Getenv("REVIEW_ANDROID_RELEASE_DIR"),
		AndroidBuildTools: os.Getenv("REVIEW_ANDROID_BUILD_TOOLS"),
		AIDirect: api.AIDirectConfig{
			OpenRouterKey:   os.Getenv("OPENROUTER_API_KEY"),
			OpenRouterModel: os.Getenv("OPENROUTER_CHAT_MODEL"),
			KuaipaoURL:      os.Getenv("KUAIPAO_RESPONSES_URL"),
			KuaipaoKey:      os.Getenv("KUAIPAO_API_KEY"),
			KuaipaoModel:    os.Getenv("KUAIPAO_TUTOR_MODEL"),
			KuaipaoImages:   os.Getenv("KUAIPAO_SUPPORTS_IMAGES") == "1",
		},
	}
	if os.Getenv("OSS_BUCKET") != "" {
		config.OSS = &api.OSSConfig{
			Endpoint:           os.Getenv("OSS_ENDPOINT"),
			InternalEndpoint:   os.Getenv("OSS_INTERNAL_ENDPOINT"),
			Bucket:             os.Getenv("OSS_BUCKET"),
			AccessKeyID:        os.Getenv("OSS_ACCESS_KEY_ID"),
			AccessKeySecret:    os.Getenv("OSS_ACCESS_KEY_SECRET"),
			PublicBaseURL:      os.Getenv("OSS_PUBLIC_BASE_URL"),
			APKDownloadBaseURL: os.Getenv("OSS_APK_DOWNLOAD_BASE_URL"),
		}
	}
	if os.Getenv("ALIBABA_APP_KEY") != "" {
		key, e := base64.StdEncoding.DecodeString(os.Getenv("ALIBABA_TOKEN_KEY"))
		if e != nil {
			return errors.New("invalid ALIBABA_TOKEN_KEY base64")
		}
		var users []string
		for _, id := range strings.Split(os.Getenv("ALIBABA_ALLOWED_USER_IDS"), ",") {
			if id = strings.TrimSpace(id); id != "" {
				users = append(users, id)
			}
		}
		config.Alibaba = &api.AlibabaConfig{AppKey: os.Getenv("ALIBABA_APP_KEY"), AppSecret: os.Getenv("ALIBABA_APP_SECRET"), CallbackURL: os.Getenv("ALIBABA_CALLBACK_URL"), Key: key, AllowedUsers: users}
	}
	if address := os.Getenv("REVIEW_SMTP_ADDR"); address != "" {
		if os.Getenv("REVIEW_SMTP_FROM") == "" {
			return errors.New("REVIEW_SMTP_FROM required")
		}
		config.Sender = api.SMTPMailer{Address: address, Username: os.Getenv("REVIEW_SMTP_USER"), Password: os.Getenv("REVIEW_SMTP_PASSWORD"), From: os.Getenv("REVIEW_SMTP_FROM")}
	}
	service, err := api.New(db, config)
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	server := &http.Server{Addr: env("REVIEW_ADDR", "127.0.0.1:3108"), Handler: service.Handler(), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 20 * time.Second, WriteTimeout: 30 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 16 * 1024}
	go func() {
		ticker := time.NewTicker(time.Hour)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				if err := service.Cleanup(ctx); err != nil {
					slog.Error("security record cleanup failed")
				}
			}
		}
	}()
	go func() {
		<-ctx.Done()
		shutdown, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = server.Shutdown(shutdown)
	}()
	slog.Info("review API listening", "address", server.Addr)
	err = server.ListenAndServe()
	if errors.Is(err, http.ErrServerClosed) {
		return nil
	}
	return err
}
func main() {
	if err := run(); err != nil {
		slog.Error("review API stopped", "error", err)
		os.Exit(1)
	}
}
